// v5.5.10 stalled at `npm dist-tag add ... latest` with E401 (run 49417977496), which kept the corpus nightly
// disarmed (watchdog signature cc3420ed1fc3e626). npm >= 11.21 replaces a configured token with the trusted-publisher
// one, which may not move dist-tags unless that is enabled on npmjs.com, so tag moves must not see the OIDC request.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';

vi.mock('node:child_process', async (importOriginal) => ({ ...(await importOriginal()), execFileSync: vi.fn() }));
const { liveReleaseProvider } = await import('../../scripts/release-transaction-provider.mjs');

const identity = { version: '9.9.9', tag: 'v9.9.9', packageIntegrity: 'sha512-x' };
const npmCall = (verb) => execFileSync.mock.calls.find(([cmd, args]) => cmd === 'npm' && args[0] === verb);
const envOf = (call) => call[2].env ?? process.env;

describe('npm credentials during a release', () => {
  beforeEach(() => {
    vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_URL', 'https://oidc.invalid');
    vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'request');
    vi.stubEnv('NODE_AUTH_TOKEN', 'registry-token');
    execFileSync.mockReset().mockReturnValue('9.9.8');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('moves latest with the registry token, hiding the OIDC request from npm', async () => {
    await liveReleaseProvider().promoteNpm(identity, '9.9.8');
    const env = envOf(npmCall('dist-tag'));
    expect(env.NODE_AUTH_TOKEN).toBe('registry-token');
    expect(env).not.toHaveProperty('ACTIONS_ID_TOKEN_REQUEST_URL');
    expect(env).not.toHaveProperty('ACTIONS_ID_TOKEN_REQUEST_TOKEN');
    expect(envOf(npmCall('view')).ACTIONS_ID_TOKEN_REQUEST_URL).toBe('https://oidc.invalid');
  });

  it('leaves OIDC available when there is no registry token to use instead', async () => {
    vi.stubEnv('NODE_AUTH_TOKEN', '');
    await liveReleaseProvider().promoteNpm(identity, '9.9.8');
    expect(envOf(npmCall('dist-tag')).ACTIONS_ID_TOKEN_REQUEST_URL).toBe('https://oidc.invalid');
  });
});
