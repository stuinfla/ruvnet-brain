import { describe, it, expect, vi } from 'vitest';
import { isPre54Version, offerLaunchConsole } from '../../bin/install.mjs';

describe('pre-5.4 upgrade automatic /rvbc (RuvNet Brain Console) launch', () => {
  it('identifies pre-5.4 versions accurately', () => {
    expect(isPre54Version('4.3.14')).toBe(true);
    expect(isPre54Version('v4.7.31')).toBe(true);
    expect(isPre54Version('5.0.0')).toBe(true);
    expect(isPre54Version('v5.3.9')).toBe(true);
    expect(isPre54Version('5.4.0')).toBe(false);
    expect(isPre54Version('v5.5.2')).toBe(false);
    expect(isPre54Version('v5.5.0')).toBe(false);
    expect(isPre54Version(null)).toBe(false);
    expect(isPre54Version('unknown')).toBe(false);
  });

  it('auto-launches /rvbc console without prompting when upgrading from <5.4 in an interactive terminal', async () => {
    const askFn = vi.fn();
    const spawnFn = vi.fn(() => ({ status: 0 }));
    const res = await offerLaunchConsole({
      interactive: true,
      upgradedFromVersion: 'v4.7.14',
      askFn,
      spawnFn,
    });
    expect(askFn).not.toHaveBeenCalled();
    expect(spawnFn).toHaveBeenCalledTimes(1);
    expect(spawnFn.mock.calls[0][1]).toEqual(expect.arrayContaining(['--serve', '--open']));
    expect(res).toEqual({ prompted: false, launched: true, autoLaunched: true });
  });

  it('still prompts normally for >=5.4 upgrades and stays silent in non-interactive/CI runs', async () => {
    const askFn = vi.fn(async () => false);
    const spawnFn = vi.fn(() => ({ status: 0 }));
    const res55 = await offerLaunchConsole({
      interactive: true,
      upgradedFromVersion: 'v5.5.2',
      askFn,
      spawnFn,
    });
    expect(askFn).toHaveBeenCalledTimes(1);
    expect(spawnFn).not.toHaveBeenCalled();
    expect(res55).toEqual({ prompted: true, launched: false, autoLaunched: false });

    const resNonInteractive = await offerLaunchConsole({
      interactive: false,
      upgradedFromVersion: 'v4.3.28',
      askFn,
      spawnFn,
    });
    expect(resNonInteractive).toEqual({ prompted: false, launched: false, autoLaunched: false });
  });
});
