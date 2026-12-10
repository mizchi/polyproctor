import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // forks = one process per file, the isolation model vitest-pool-fastforks optimises
    pool: 'forks',
  },
});
