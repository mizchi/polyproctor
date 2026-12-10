import { defineConfig } from 'e2e';
import { web } from '@e2e-dev/web';

// The orchestrator injects PTS_CDP_ENDPOINT from the shared `browser` service,
// so e2e workers attach over CDP instead of launching their own Chromium.
const cdp = process.env.PTS_CDP_ENDPOINT;

export default defineConfig({
  projectId: 'dev.pts.fixture',
  tests: 'tests/**/*.e2e.ts',
  targets: [
    {
      name: 'web',
      engine: web(cdp ? { connect: { cdpEndpoint: async () => cdp } } : {}),
      app: { url: process.env.PTS_BASE_URL ?? 'http://127.0.0.1:4173' },
    },
  ],
});
