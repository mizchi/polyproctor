// probes/pw-retry/run.sh: Playwright's own retry against a second runner process (README 17)
export default { testDir: '.', testMatch: '*.spec.mjs', fullyParallel: true, workers: 2, reporter: 'line', use: { launchOptions: process.env.PTS_CHROMIUM ? { executablePath: process.env.PTS_CHROMIUM } : {} } };
