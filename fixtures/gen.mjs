// Deterministic workload generator for the fixtures.
// Each test burns CPU for a Zipf-like duration so that the suites have a long tail,
// which is what makes scheduling interesting. Re-run with: node fixtures/gen.mjs
import { mkdirSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const zipf = (n, top, alpha) => Array.from({ length: n }, (_, i) => Math.round(top * (i + 1) ** -alpha));
// Interleave so that file name order is not duration order (runners often go alphabetically).
const shuffle = (xs) => xs.map((x, i) => [((i * 7919) % 104729), x]).sort((a, b) => a[0] - b[0]).map(([, x]) => x);
const pad = (i) => String(i + 1).padStart(2, '0');
const write = (p, s) => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), s); };
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

// ---- calibration: burn(ms) does a FIXED amount of work (ms * ITERS_PER_MS iterations),
// so that under CPU contention a test gets slower, like real tests do.
// A wall-clock busy loop would hide the cost of oversubscribing the cores.
const calibrate = {
  js() {
    let n = 0, x = 0;
    const t = performance.now();
    while (performance.now() - t < 400) { for (let i = 0; i < 10000; i++) x += Math.sqrt(x + i); n += 10000; }
    return Math.round(n / (performance.now() - t));
  },
  py() {
    const code = 'import math,time\nn=0;x=0.0;t=time.perf_counter()\nwhile time.perf_counter()-t<0.4:\n  for i in range(10000): x+=math.sqrt(x+i)\n  n+=10000\nprint(round(n/((time.perf_counter()-t)*1000)))';
    return Number(execFileSync('python3', ['-c', code]).toString().trim());
  },
  go() {
    const dir = mkdtempSync(join(tmpdir(), 'proctor-cal-'));
    writeFileSync(join(dir, 'main.go'), 'package main\nimport ("fmt";"math";"time")\nfunc main(){n:=0;x:=0.0;t:=time.Now()\nfor time.Since(t)<400*time.Millisecond{for i:=0;i<10000;i++{x+=math.Sqrt(x+float64(i))};n+=10000}\nfmt.Println(int(float64(n)/float64(time.Since(t).Milliseconds())), x>0)}\n');
    const out = execFileSync('go', ['run', 'main.go'], { cwd: dir, env: { ...process.env, GOFLAGS: '' } }).toString().trim().split(' ')[0];
    rmSync(dir, { recursive: true, force: true });
    return Number(out);
  },
};
const ITERS = { js: calibrate.js(), py: calibrate.py(), go: calibrate.go() };

const burnJs = `// Fixed amount of CPU work, calibrated by gen.mjs: ${ITERS.js} iterations ~ 1ms on the
// machine that generated it. Under contention it takes longer, like real work.
// PROCTOR_BURN_SCALE=0 removes the work, leaving only the runner and driver overhead.
export function burn(ms) {
  let x = 1;
  const n = ms * ${ITERS.js} * Number(process.env.PROCTOR_BURN_SCALE ?? 1);
  for (let i = 0; i < n; i++) x += Math.sqrt(x + i);
  return x;
}
`;

const plan = {
  vitest: shuffle(zipf(40, 2000, 1.0)),
  playwright: shuffle(zipf(12, 2500, 0.7)),
  e2e: shuffle(zipf(6, 1500, 0.5)),
  pytest: shuffle(zipf(16, 3000, 0.8)),
  go: shuffle(zipf(6, 3000, 1.0)),
};

// ---- vitest
rmSync(join(root, 'vitest/tests'), { recursive: true, force: true });
write('vitest/burn.js', burnJs);
plan.vitest.forEach((ms, i) => {
  const a = Math.round(ms * 0.7), b = ms - a;
  write(`vitest/tests/unit${pad(i)}.test.ts`, `import { test, expect } from 'vitest';
import { burn } from '../burn.js';

test('unit${pad(i)} heavy part', () => {
  expect(burn(${a})).toBeGreaterThan(0);
});

test('unit${pad(i)} light part', () => {
  expect(burn(${b})).toBeGreaterThan(0);
});
`);
});

// ---- playwright
rmSync(join(root, 'playwright/tests'), { recursive: true, force: true });
write('playwright/burn.js', burnJs);
plan.playwright.forEach((ms, i) => {
  write(`playwright/tests/flow${pad(i)}.spec.ts`, `import { test, expect } from '@playwright/test';
import { burn } from '../burn.js';

test('flow${pad(i)} increments the counter', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Increment' }).click();
  await expect(page.getByRole('status')).toHaveText('1');
  burn(${ms});
});
`);
});

// ---- e2e (npm "e2e", agentic E2E). Locator-only steps: no model call.
rmSync(join(root, 'e2e/tests'), { recursive: true, force: true });
write('e2e/burn.ts', burnJs.replace('export function burn(ms)', 'export function burn(ms: number)'));
plan.e2e.forEach((ms, i) => {
  write(`e2e/tests/journey${pad(i)}.e2e.ts`, `import { test, expect } from 'e2e';
import { burn } from '../burn.ts';

test('journey${pad(i)} increments the counter', async ({ app, screen }) => {
  await app.open('/');
  await screen.getByRole('button', { name: 'Increment' }).click();
  await expect(screen.getByRole('status')).toContainText('1');
  burn(${ms});
});
`);
});

// ---- pytest (no xdist: one process = one core, the orchestrator has to split it)
rmSync(join(root, 'pytest/tests'), { recursive: true, force: true });
write('pytest/burn.py', `import math
import os

# Fixed amount of CPU work, calibrated by gen.mjs: ${ITERS.py} iterations ~ 1ms.
ITERS_PER_MS = ${ITERS.py}
SCALE = float(os.environ.get("PROCTOR_BURN_SCALE", "1"))


def burn(ms):
    x = 1.0
    for i in range(int(ms * ITERS_PER_MS * SCALE)):
        x += math.sqrt(x + i)
    return x
`);
write('pytest/conftest.py', `import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
`);
plan.pytest.forEach((ms, i) => {
  write(`pytest/tests/test_mod${pad(i)}.py`, `from burn import burn


def test_mod${pad(i)}():
    assert burn(${ms}) > 0
`);
});

// ---- go (packages are the unit; go test -p controls package parallelism)
rmSync(join(root, 'go/pkg'), { recursive: true, force: true });
write('go/go.mod', 'module example.com/proctorfixture\n\ngo 1.24\n');
plan.go.forEach((ms, i) => {
  write(`go/pkg/p${pad(i)}/p_test.go`, `package p${pad(i)}

import (
	"math"
	"os"
	"strconv"
	"testing"
)

// Fixed amount of CPU work, calibrated by gen.mjs: ${ITERS.go} iterations ~ 1ms.
func burn(ms int) float64 {
	scale, err := strconv.ParseFloat(os.Getenv("PROCTOR_BURN_SCALE"), 64)
	if err != nil {
		scale = 1
	}
	x := 1.0
	n := int(float64(ms*${ITERS.go}) * scale)
	for i := 0; i < n; i++ {
		x += math.Sqrt(x + float64(i))
	}
	return x
}

func TestP${pad(i)}(t *testing.T) {
	if burn(${ms}) <= 0 {
		t.Fatal("unexpected")
	}
}
`);
});

const summary = Object.fromEntries(Object.entries(plan).map(([k, v]) => [k, { files: v.length, cpuMs: sum(v), maxMs: Math.max(...v) }]));
write('workload.json', JSON.stringify({ itersPerMs: ITERS, suites: summary }, null, 2) + '\n');
console.log(summary, 'total cpu ms', sum(Object.values(plan).flat()));
