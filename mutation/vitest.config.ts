import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: fileURLToPath(new URL('..', import.meta.url)),
  resolve: { alias: { 'node:test': fileURLToPath(new URL('node-test.ts', import.meta.url)) } },
  test: {
    include: ['test/*.test.ts'],
    setupFiles: ['mutation/vitest-setup.ts'],
    pool: 'forks',
    // These files launch their own worker pools. Keep the timed CLI tests from competing
    // with other suites during the instrumented baseline, without changing their budgets.
    fileParallelism: false,
    testTimeout: 0,
    hookTimeout: 0,
  },
});
