// probes/pw-retry/run.sh: Playwright's own retry against a second runner process (docs/results.md §17)
export default { testDir: '.', testMatch: '*.spec.mjs', fullyParallel: true, workers: 2, reporter: 'line', use: { launchOptions: process.env.PROCTOR_CHROMIUM ? { executablePath: process.env.PROCTOR_CHROMIUM } : {} } };
