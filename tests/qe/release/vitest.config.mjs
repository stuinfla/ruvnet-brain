import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'tests/qe/release/**/*.test.mjs',
      'tests/qe/security/release-abuse-cases.test.mjs',
      'tests/qe/gpt56/worker-concurrency-retirement.test.mjs',
    ],
    testTimeout: 30_000,
    hookTimeout: 180_000,
  },
});
