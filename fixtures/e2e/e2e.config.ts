import { defineConfig } from 'e2e';
import { web } from '@e2e-dev/web';

// The orchestrator injects PROCTOR_CDP_ENDPOINT from the shared `browser` service,
// so e2e workers attach over CDP instead of launching their own Chromium.
const cdp = process.env.PROCTOR_CDP_ENDPOINT;

export default defineConfig({
  projectId: 'dev.proctor.fixture',
  tests: 'tests/**/*.e2e.ts',
  targets: [
    {
      name: 'web',
      engine: web(cdp ? { connect: { cdpEndpoint: async () => cdp } } : {}),
      app: { url: process.env.PROCTOR_BASE_URL ?? 'http://127.0.0.1:4173' },
    },
  ],
});
