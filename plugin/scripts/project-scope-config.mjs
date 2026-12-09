// project-scope-config.mjs — Project-scoped installation & read-only config printer for RuvNet Brain.
//
// Lets workshop/multi-repo users wire RuvNet Brain into ONE project at a time without flipping any
// user-level switch, editing ~/.claude or ~/.codex, or installing a background updater:
//   - `--print-config`: prints the exact `.mcp.json` block and writes ZERO files anywhere.
//   - `--scope project`: writes ONLY `<projectDir>/.mcp.json` (merging cleanly with other servers)
//     and saves the owner's 3 per-project dials (`scope`, `corpusMode`, `updatePolicy`) inside
//     ~/.config/ruvnet-brain/project-dials.json (never inside a git-tracked file).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PROJECT_DIAL_CORPUS_MODES,
  PROJECT_DIAL_UPDATE_POLICIES,
  canonicalProjectRoot,
  saveProjectDials,
} from './user-settings.mjs';

export const DEFAULT_HOSTED_MCP_URL = 'https://ruvnet-brain.isovision.ai/mcp';

export function buildProjectMcpConfig({
  corpusMode = 'local',
  hostedUrl = DEFAULT_HOSTED_MCP_URL,
  kbDir = null,
  settingsFile = null,
  pinnedVersion = null,
  home = os.homedir(),
} = {}) {
  const mode = PROJECT_DIAL_CORPUS_MODES.includes(corpusMode) ? corpusMode : 'local';
  const resolvedKb = kbDir || path.join(home, '.cache', 'ruvnet-brain', 'kb');

  if (mode === 'hosted') {
    return {
      mcpServers: {
        'ruvnet-brain': {
          type: 'http',
          url: hostedUrl || DEFAULT_HOSTED_MCP_URL,
        },
      },
    };
  }

  const pkgSpec = pinnedVersion ? `ruvnet-brain@${pinnedVersion}` : 'ruvnet-brain';
  const env = {
    RUVNET_CORPUS_MODE: mode,
    RUVNET_BRAIN_KB: resolvedKb,
  };
  if (settingsFile) env.RUVNET_SETTINGS_FILE = settingsFile;
  if (mode === 'hosted-explicit-only' && hostedUrl) {
    env.RUVNET_HOSTED_MCP_URL = hostedUrl;
  }

  return {
    mcpServers: {
      'ruvnet-brain': {
        command: 'npx',
        args: ['-y', pkgSpec, '--mcp'],
        env,
      },
    },
  };
}

export function applyProjectScopeInstall({
  projectDir = process.cwd(),
  scope = 'project',
  corpusMode = 'local',
  updatePolicy = 'auto',
  pinnedVersion = null,
  knowledgeAutoUpdate = null,
  hostedUrl = DEFAULT_HOSTED_MCP_URL,
  kbDir = null,
  projectDialsFile = null,
  home = os.homedir(),
  env = process.env,
} = {}) {
  const root = canonicalProjectRoot(projectDir);
  if (!root || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return { ok: false, error: `Project directory does not exist: ${projectDir}` };
  }
  if (scope === 'off') {
    const dials = { scope: 'off' };
    const saved = saveProjectDials(root, dials, { file: projectDialsFile, env, home });
    if (!saved.ok) return { ok: false, error: `Failed saving project dials: ${saved.log}` };
    return { ok: true, projectRoot: root, mcpFile: null, dialsFile: saved.file, dials, userFilesTouched: false };
  }
  const mode = PROJECT_DIAL_CORPUS_MODES.includes(corpusMode) ? corpusMode : null;
  if (!mode) {
    return { ok: false, error: `Invalid --corpus-mode ${JSON.stringify(corpusMode)} (expected ${PROJECT_DIAL_CORPUS_MODES.join(', ')})` };
  }
  const policy = PROJECT_DIAL_UPDATE_POLICIES.includes(updatePolicy) ? updatePolicy : null;
  if (!policy) {
    return { ok: false, error: `Invalid --update-policy ${JSON.stringify(updatePolicy)} (expected ${PROJECT_DIAL_UPDATE_POLICIES.join(', ')})` };
  }

  const snippet = buildProjectMcpConfig({
    corpusMode: mode,
    hostedUrl,
    kbDir,
    pinnedVersion,
    home,
  });

  const mcpFile = path.join(root, '.mcp.json');
  let existing = {};
  if (fs.existsSync(mcpFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(mcpFile, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        existing = parsed;
      } else {
        return { ok: false, error: `Existing ${mcpFile} is not a JSON object — refusing to overwrite` };
      }
    } catch (err) {
      return { ok: false, error: `Existing ${mcpFile} is not valid JSON (${err.message}) — refusing to overwrite` };
    }
  }

  const merged = {
    ...existing,
    mcpServers: {
      ...(existing.mcpServers && typeof existing.mcpServers === 'object' ? existing.mcpServers : {}),
      'ruvnet-brain': snippet.mcpServers['ruvnet-brain'],
    },
  };
  fs.writeFileSync(mcpFile, `${JSON.stringify(merged, null, 2)}\n`);

  const dials = {
    scope: 'project',
    corpusMode: mode,
    updatePolicy: policy,
    ...(pinnedVersion ? { pinnedVersion } : {}),
    ...(typeof knowledgeAutoUpdate === 'boolean' ? { knowledgeAutoUpdate } : {}),
  };
  const saved = saveProjectDials(root, dials, { file: projectDialsFile, env, home });
  if (!saved.ok) {
    return { ok: false, error: `Wrote ${mcpFile}, but failed saving project dials: ${saved.log}` };
  }

  return {
    ok: true,
    projectRoot: root,
    mcpFile,
    dialsFile: saved.file,
    dials: saved.dials,
    mcpEntry: snippet.mcpServers['ruvnet-brain'],
  };
}
