import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import config from '../../vitest.config.mjs';

describe('QA diagnostic output budget', () => {
  it('bounds giant source diffs without changing assertion outcomes', () => {
    expect(config.test.diff.truncateThreshold).toBeLessThanOrEqual(40);
    expect(config.test.diff.truncateAnnotation).toContain('truncated');

    const source = Array.from({ length: 5000 }, (_, i) => `installer line ${i}`).join('\n');
    expect(() => expect(source).toContain('required contract')).toThrow();

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-diff-budget-'));
    try {
      const cfgFile = path.join(dir, 'vitest.config.mjs');
      const probeFile = path.join(dir, 'diff-probe.test.mjs');
      fs.writeFileSync(
        cfgFile,
        `export default { test: { include: ['diff-probe.test.mjs'], diff: ${JSON.stringify(config.test.diff)} } };\n`,
      );
      fs.writeFileSync(
        probeFile,
        `import { expect, it } from 'vitest';
it('fails with giant string', () => {
  const source = Array.from({ length: 5000 }, (_, i) => 'installer line ' + i).join('\\n');
  expect(source).toBe('required contract');
});\n`,
      );
      const r = spawnSync(
        process.execPath,
        [path.resolve('node_modules/vitest/vitest.mjs'), 'run', '--root', dir, '--config', cfgFile, 'diff-probe.test.mjs'],
        { encoding: 'utf8', timeout: 30_000, env: { ...process.env, NO_COLOR: '1' } },
      );
      const output = `${r.stdout || ''}\n${r.stderr || ''}`;
      expect(r.status).not.toBe(0);
      expect(output.length).toBeLessThan(8000);
      expect(output).toContain('required contract');
      expect(output).toContain('truncated');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
