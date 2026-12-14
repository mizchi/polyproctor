// The bookshop's config (pts.realworld.json) in the shapes the realworld probes run it in.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Config = { suites: { coverage?: unknown; command?: { run: string[]; env?: Record<string, string> } }[] };

/** the config less its coverage: no coverage spec, no coverage argument or environment */
export function withoutCoverage(config: Config): Config {
  return {
    ...config,
    suites: config.suites.map((x) => ({
      ...Object.fromEntries(Object.entries(x).filter(([k]) => k !== 'coverage')),
      ...(x.command
        ? {
            command: {
              ...x.command,
              run: x.command.run.filter((a) => !a.startsWith('--coverage=')),
              ...(x.command.env ? { env: Object.fromEntries(Object.entries(x.command.env).filter(([k]) => !k.startsWith('PTS_COVERAGE'))) } : {}),
            },
          }
        : {}),
    })),
  };
}

/** pts.realworld.json written to .pts/<name>.json (its state then goes to .pts/<name>), less its coverage with nocov */
export function derivedConfig(root: string, name: string, o: { nocov?: boolean } = {}): string {
  const config = JSON.parse(readFileSync(join(root, 'pts.realworld.json'), 'utf8')) as Config;
  const path = join(root, '.pts', `${name}.json`);
  mkdirSync(join(root, '.pts'), { recursive: true });
  writeFileSync(path, JSON.stringify(o.nocov ? withoutCoverage(config) : config, null, 2));
  return path;
}
