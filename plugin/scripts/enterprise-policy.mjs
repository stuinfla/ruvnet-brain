// enterprise-policy.mjs — admin-owned, read-only enterprise policy overrides.
//
// Reads `/etc/ruvnet-brain/policy.json` (overridable via `RUVNET_ENTERPRISE_POLICY_FILE` for tests).
// Policy keys ALWAYS win over user-level settings in `~/.config/ruvnet-brain/settings.json`.
// Total by construction: missing, unreadable, or malformed policy files never throw.

import fs from 'node:fs';

export const DEFAULT_ENTERPRISE_POLICY_FILE = '/etc/ruvnet-brain/policy.json';

export const CORPUS_MODES = Object.freeze(['local', 'hosted-explicit-only', 'hosted']);
export const ADVISOR_MODES = Object.freeze(['read-only', 'full']);
export const UPDATE_POLICIES = Object.freeze(['manual', 'auto-github-signed']);

export const ENTERPRISE_POLICY_KEYS = Object.freeze([
  'corpusMode',
  'advisorMode',
  'updatePolicy',
  'airgapped',
  'respectPinnedPackages',
  'excludedRoots',
  'hostedUrl',
]);

const ALLOWED_KEYS = new Set(ENTERPRISE_POLICY_KEYS);

export const FAIL_CLOSED_POLICY = Object.freeze({
  corpusMode: 'local',
  advisorMode: 'read-only',
  updatePolicy: 'manual',
  airgapped: true,
});

const FAIL_CLOSED_LOCKED_KEYS = Object.freeze(Object.keys(FAIL_CLOSED_POLICY));

function failClosedResult(policyFile, reason, warnings = []) {
  return {
    present: true,
    failClosed: true,
    path: policyFile,
    lockedKeys: FAIL_CLOSED_LOCKED_KEYS,
    policy: FAIL_CLOSED_POLICY,
    error: reason,
    errors: [{ key: null, reason }],
    warnings,
  };
}

export function enterprisePolicyPath(env = process.env) {
  const override = env && typeof env.RUVNET_ENTERPRISE_POLICY_FILE === 'string'
    ? env.RUVNET_ENTERPRISE_POLICY_FILE.trim()
    : '';
  return override || DEFAULT_ENTERPRISE_POLICY_FILE;
}

function isValidHttpUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Validate a raw parsed enterprise policy object.
 * Never throws; drops unknown or malformed keys and records errors/warnings.
 */
export function validateEnterprisePolicy(input) {
  const policy = {};
  const errors = [];
  const warnings = [];

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    errors.push({ key: null, reason: 'enterprise policy must be a JSON object' });
    return { ok: false, policy, lockedKeys: [], errors, warnings };
  }

  for (const [key, raw] of Object.entries(input)) {
    if (!ALLOWED_KEYS.has(key)) {
      warnings.push({ key, reason: 'unknown enterprise policy key — ignored' });
      continue;
    }

    if (key === 'corpusMode') {
      if (typeof raw !== 'string' || !CORPUS_MODES.includes(raw)) {
        errors.push({ key, reason: `expected one of ${CORPUS_MODES.join(' | ')}` });
        continue;
      }
      policy.corpusMode = raw;
    } else if (key === 'advisorMode') {
      if (typeof raw !== 'string' || !ADVISOR_MODES.includes(raw)) {
        errors.push({ key, reason: `expected one of ${ADVISOR_MODES.join(' | ')}` });
        continue;
      }
      policy.advisorMode = raw;
    } else if (key === 'updatePolicy') {
      if (typeof raw !== 'string' || !UPDATE_POLICIES.includes(raw)) {
        errors.push({ key, reason: `expected one of ${UPDATE_POLICIES.join(' | ')}` });
        continue;
      }
      policy.updatePolicy = raw;
    } else if (key === 'airgapped' || key === 'respectPinnedPackages') {
      if (typeof raw !== 'boolean') {
        errors.push({ key, reason: 'expected a boolean' });
        continue;
      }
      policy[key] = raw;
    } else if (key === 'excludedRoots') {
      if (!Array.isArray(raw) || raw.some((item) => typeof item !== 'string' || !item.trim())) {
        errors.push({ key, reason: 'expected an array of non-empty path strings' });
        continue;
      }
      policy.excludedRoots = Object.freeze(raw.map((item) => item.trim()));
    } else if (key === 'hostedUrl') {
      if (!isValidHttpUrl(raw)) {
        errors.push({ key, reason: 'expected a valid http(s) URL' });
        continue;
      }
      policy.hostedUrl = raw.trim();
    }
  }

  // Airgapped enterprise policy implies local-only corpus even if corpusMode wasn't restated.
  if (policy.airgapped === true && !Object.hasOwn(policy, 'corpusMode')) {
    policy.corpusMode = 'local';
  }

  const lockedKeys = Object.freeze(Object.keys(policy));
  return {
    ok: errors.length === 0,
    policy: Object.freeze(policy),
    lockedKeys,
    errors,
    warnings,
  };
}

/**
 * Load and validate `/etc/ruvnet-brain/policy.json` (or `RUVNET_ENTERPRISE_POLICY_FILE`).
 * Never throws on missing, unreadable, or malformed files.
 * Fails CLOSED when a policy file exists on disk but is unreadable or malformed.
 */
export function loadEnterprisePolicy({ file, env = process.env } = {}) {
  const policyFile = typeof file === 'string' && file.trim() ? file.trim() : enterprisePolicyPath(env);
  let raw;
  try {
    raw = fs.readFileSync(policyFile, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT' && !fs.existsSync(policyFile)) {
      return {
        present: false,
        failClosed: false,
        path: policyFile,
        lockedKeys: Object.freeze([]),
        policy: Object.freeze({}),
        errors: [],
        warnings: [],
      };
    }
    const reason = `enterprise policy unreadable (${error?.code || error?.message || 'unknown'})`;
    return failClosedResult(policyFile, reason);
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const reason = `enterprise policy is not valid JSON (${error.message})`;
    return failClosedResult(policyFile, reason);
  }

  const result = validateEnterprisePolicy(parsed);
  if (!result.ok && result.lockedKeys.length === 0 && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) {
    const reason = result.errors[0]?.reason || 'enterprise policy must be a JSON object';
    return failClosedResult(policyFile, reason, result.warnings);
  }

  return {
    present: true,
    failClosed: false,
    path: policyFile,
    lockedKeys: result.lockedKeys,
    policy: result.policy,
    errors: result.errors,
    warnings: result.warnings,
  };
}

/**
 * Merge user settings with enterprise policy overrides.
 * Enterprise policy keys ALWAYS win over user settings.
 */
export function mergeWithEnterprisePolicy(userValues = {}, policyResult = null, { onlyKeys = null } = {}) {
  const merged = { ...(userValues && typeof userValues === 'object' ? userValues : {}) };
  if (!policyResult?.present || !policyResult.policy) return merged;
  for (const [key, value] of Object.entries(policyResult.policy)) {
    if (onlyKeys && !onlyKeys.has(key)) continue;
    merged[key] = value;
  }
  return merged;
}
