// The run-wide gate (src/executor.ts): cargo and pytest, and the batches' temporary directories

import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { History } from '../src/history.ts';
import type { SuiteSpec } from '../src/model.ts';
import { tempDir } from './tmp.ts';
import { hasCargo, hasPytest, files, inBatches } from './gate-lib.ts';

test('gate: a package of another batch that does not build stops every batch, as one cargo test does', { skip: !hasCargo && 'no cargo' }, async () => {
  const pkg = (name: string) => `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n`;
  const dir = files({
    'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\nresolver = "2"\n',
    'crates/a/Cargo.toml': pkg('alpha'),
    'crates/a/src/lib.rs': '#[test]\nfn fine() {}\n',
    'crates/b/Cargo.toml': pkg('beta'),
    'crates/b/src/lib.rs': '#[test]\nfn fine_too() {}\n',
  });
  const suite: SuiteSpec = { name: 'rs', adapter: 'cargo', cwd: '.' } as SuiteSpec;
  const units = [['crates/a/src/lib.rs'], ['crates/b/src/lib.rs']];
  // all build: each batch runs its binaries from the gate's capture
  const ok = await inBatches(dir, suite, units);
  assert.equal(ok.gate, '0', ok.out);
  assert.deepEqual(ok.batches.map((b) => [b.code, b.cases]), [[0, ['crates/a/src/lib.rs fine passed']], [0, ['crates/b/src/lib.rs fine_too passed']]]);
  // beta does not build: alpha's batch runs no test either
  writeFileSync(join(dir, 'crates/b/src/lib.rs'), '#[test]\nfn broken() { undefined() }\n');
  const no = await inBatches(dir, suite, units);
  assert.equal(no.gate, '101');
  assert.match(no.out, /could not compile `beta`/);
  assert.deepEqual(no.batches.map((b) => [b.code, b.cases]), [[101, []], [101, []]]);
});

test('gate: a file of another batch that does not collect stops every batch, as one pytest does', { skip: !hasPytest && 'no pytest' }, async () => {
  const dir = files({
    'test_ok.py': 'def test_a():\n    pass\n\ndef test_b():\n    pass\n',
    'test_bad.py': 'import nope\n\ndef test_x():\n    pass\n',
  });
  const units = [['test_ok.py'], ['test_bad.py']];
  // the pytest adapter (JUnit): no test runs; the batches all start: they are the gate
  const junit = await inBatches(dir, { name: 'py', adapter: 'pytest', cwd: '.' } as SuiteSpec, units);
  assert.deepEqual(junit.covers, []);
  assert.deepEqual(junit.batches.map((b) => b.code), [2, 2]);
  assert.deepEqual(junit.batches[0].cases, []);
  // one after the other: the second starts with the first, held, and collects its own files (no gate)
  const seq = await inBatches(dir, { name: 'py', adapter: 'pytest', cwd: '.' } as SuiteSpec, units, 'sequential');
  assert.deepEqual(seq.covers, []);
  assert.equal(seq.gate, '0', seq.out);
  assert.deepEqual(seq.batches.map((b) => b.code), [2, 2]);
  // with src/pytest_proctor.py (TAP), its tests did not run; the gate is the command's, collecting
  const command = {
    run: ['python3', '-m', 'pytest', '-p', 'no:cacheprovider', '-p', 'no:terminal', '-p', 'pytest_proctor', '{units}'],
    discover: { glob: 'test_*.py' },
    format: 'tap',
    env: { PYTHONPATH: '{ppr}/src' },
  };
  const stopped = [
    [2, ['test_ok.py test_a skipped: the test did not run: 1 error during collection', 'test_ok.py test_b skipped: the test did not run: 1 error during collection']],
    [2, ['test_bad.py test_bad.py failed']],
  ];
  for (const strategy of ['parallel', 'sequential'] as const) {
    const tap = await inBatches(dir, { name: 'tap', adapter: 'command', cwd: '.', command } as SuiteSpec, units, strategy);
    assert.deepEqual(tap.batches.map((b) => [b.code, b.cases]), stopped, strategy);
    assert.deepEqual(tap.covers, []);
  }
  // two that do not collect, in two batches (and the gate's): pytest's count of them all
  writeFileSync(join(dir, 'test_bad2.py'), 'import nope2\n');
  const two = await inBatches(dir, { name: 'tap', adapter: 'command', cwd: '.', command } as SuiteSpec, [['test_ok.py'], ['test_bad.py'], ['test_bad2.py']], 'sequential');
  assert.deepEqual(two.batches[0].cases, ['test_ok.py test_a skipped: the test did not run: 2 errors during collection', 'test_ok.py test_b skipped: the test did not run: 2 errors during collection']);
  // collected: each batch runs its own, each file collected once (the held one's too); a held batch
  // runs when its turn comes, its time from then
  const imports = join(dir, 'imports.log');
  const once = (name: string) => `open(${JSON.stringify(imports)}, "a").write("${name}\\n")\n`;
  writeFileSync(join(dir, 'test_ok.py'), `${once('ok')}import time\n\ndef test_a():\n    time.sleep(0.5)\n\ndef test_b():\n    pass\n`);
  writeFileSync(join(dir, 'test_bad.py'), `${once('bad')}def test_x():\n    pass\n`);
  writeFileSync(join(dir, 'test_bad2.py'), '');
  for (const strategy of ['parallel', 'sequential'] as const) {
    writeFileSync(imports, '');
    const fine = await inBatches(dir, { name: 'tap', adapter: 'command', cwd: '.', command } as SuiteSpec, units, strategy);
    assert.equal(fine.gate, '0');
    assert.deepEqual(fine.batches.map((b) => [b.code, b.cases]), [[0, ['test_ok.py test_a passed', 'test_ok.py test_b passed']], [0, ['test_bad.py test_x passed']]]);
    assert.deepEqual(readFileSync(imports, 'utf8').split('\n').filter(Boolean).sort(), ['bad', 'ok'], strategy);
    if (strategy === 'sequential') {
      const [b0, b1] = fine.runs;
      assert.ok(b1.startMs >= b0.endMs, `${b1.startMs} ${b0.endMs}`);
      // (shorter than the first's, which collected and slept 0.5s: not a time in ms, which a slow
      // machine's pytest teardown alone can pass)
      assert.ok(b1.endMs - b1.startMs < b0.endMs - b0.startMs, `${b1.endMs - b1.startMs} ${b0.endMs - b0.startMs}`);
      // its overhead from its start, its own collection in it as in the first's, less its wait for its turn
      assert.ok((b1.waitedMs ?? 0) >= 400, `${b1.waitedMs}`);
      assert.ok(b1.residualMs >= 0 && b1.residualMs < b1.endMs - b0.startMs - 400, `${b1.residualMs}`);
      if (process.platform === 'linux') assert.ok((b1.heldRssMb ?? 0) > 1, `${b1.heldRssMb}`);
    }
  }
  // no memory to hold them: the gate collects for the batches that have not started
  writeFileSync(imports, '');
  const capped = await inBatches(dir, { name: 'tap', adapter: 'command', cwd: '.', command } as SuiteSpec, units, 'sequential', { heldMemoryMb: 0 });
  assert.deepEqual(capped.covers, ['b1']);
  assert.equal(capped.gate, '0');
  assert.deepEqual(capped.batches.map((b) => [b.code, b.cases]), [[0, ['test_ok.py test_a passed', 'test_ok.py test_b passed']], [0, ['test_bad.py test_x passed']]]);
  assert.equal(capped.runs[1].heldRssMb, undefined);
});

test("a batch's process, and the gate's, get a temporary directory of their own (PROCTOR_TMP), removed when it ends, killed or not", async () => {
  const dir = files({
    // each process says its directory and leaves a file there; one is killed (SIGKILL: nothing of its own runs).
    // The batches wait for the gate's answer, as runners do (else the gate is stopped once they are done)
    't.mjs': [
      "import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';",
      "import { join } from 'node:path';",
      'const units = process.argv.slice(2);',
      "mkdirSync(join(process.env.PROCTOR_TMP, 'work'));",
      "writeFileSync(join(process.env.PROCTOR_TMP, 'work', 'left'), 'x');",
      "appendFileSync('tmps.txt', `${units[0] === '--gate' ? 'gate' : 'batch'} ${process.env.PROCTOR_TMP}\\n`);",
      "if (units[0] === '--gate') process.exit(0);",
      "while (process.env.PROCTOR_GATE && !existsSync(join(process.env.PROCTOR_GATE, 'exit'))) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);",
      "console.log(['TAP version 13', ...units.map((u, i) => `ok ${i + 1} - ${u}`), `1..${units.length}`].join('\\n'));",
      "if (units.includes('killed.t')) process.kill(process.pid, 'SIGKILL');",
      '',
    ].join('\n'),
    'a.t': '',
    'killed.t': '',
  });
  const command = { run: ['node', 't.mjs', '{units}'], gate: ['node', 't.mjs', '--gate'], discover: { glob: '*.t' }, format: 'tap' };
  const r = await inBatches(dir, { name: 'tmp', adapter: 'command', cwd: '.', command } as SuiteSpec, [['a.t'], ['killed.t']]);
  assert.equal(r.gate, '0', r.out);
  // the killed one: no exit code (close gives null), 1
  assert.deepEqual(r.runs.map((b) => b.code).sort(), [0, 1], r.out);
  const lines = readFileSync(join(dir, 'tmps.txt'), 'utf8').split('\n').filter(Boolean).map((l) => l.split(' '));
  assert.equal(lines.filter(([who]) => who === 'gate').length, 1, lines.join(' '));
  assert.ok(lines.filter(([who]) => who === 'batch').length >= 2, lines.join(' '));
  const tmps = lines.map(([, t]) => t);
  assert.equal(new Set(tmps).size, tmps.length);
  for (const t of tmps) {
    assert.ok(t.startsWith(join(tmpdir(), 'ppr-tmp-')), t);
    assert.equal(existsSync(t), false, t);
  }
});

test('gate: held batches leave room for what the running ones are to take, and let go of theirs when the memory runs short', { skip: !hasPytest && 'no pytest' }, async () => {
  const imports = join(tempDir('ppr-held-mem-'), 'imports.log');
  const once = (name: string) => `open(${JSON.stringify(imports)}, "a").write("${name}\\n")\n`;
  const dir = files({
    'test_a.py': `${once('a')}import time\n\ndef test_a():\n    time.sleep(1.5)\n`,
    'test_b.py': `${once('b')}def test_b():\n    pass\n`,
    'test_c.py': `${once('c')}def test_c():\n    pass\n`,
  });
  const command = {
    run: ['python3', '-m', 'pytest', '-p', 'no:cacheprovider', '-p', 'no:terminal', '-p', 'pytest_proctor', '{units}'],
    discover: { glob: 'test_*.py' },
    format: 'tap',
    env: { PYTHONPATH: '{ppr}/src' },
  };
  const suite = { name: 'tap', adapter: 'command', cwd: '.', command } as SuiteSpec;
  const units = [['test_a.py'], ['test_b.py'], ['test_c.py']];
  const passed = [[0, ['test_a.py test_a passed']], [0, ['test_b.py test_b passed']], [0, ['test_c.py test_c passed']]];
  // 2000 MB available, 200 MB a held one, the running one to take 256 MB (no run has said): half of the rest holds both
  const history = (runMb?: number) => {
    const h = new History(join(dir, `history-${runMb}.json`));
    h.observeHeldRss('tap', 200);
    if (runMb) h.observeRunRss('tap', runMb);
    return h;
  };
  const both = await inBatches(dir, suite, units, 'sequential', { history: history(), memAvailableMb: () => 2000 });
  assert.deepEqual(both.covers, []);
  // 1000 MB: the running one's 256 MB leave room for one
  assert.deepEqual((await inBatches(dir, suite, units, 'sequential', { history: history(), memAvailableMb: () => 1000 })).covers, ['b2']);
  assert.deepEqual(both.batches.map((b) => [b.code, b.cases]), passed);
  // the first, running, took 600 MB before: what it is yet to take leaves room for one
  const logs: string[] = [];
  const one = await inBatches(dir, suite, units, 'sequential', { history: history(600), memAvailableMb: () => 1000, log: (l) => logs.push(l) });
  assert.deepEqual(one.covers, ['b2'], logs.join('\n'));
  assert.ok(logs.some((l) => /^hold  tap: the running batches to grow by \d+ MB$/.test(l)), logs.join('\n'));
  assert.deepEqual(one.batches.map((b) => [b.code, b.cases]), passed);
  // both held, then the memory runs short while the first runs: the last to run, once it has
  // collected, lets go of its memory, and collects again at its turn; the other stays held. The
  // memory runs short once the last has collected: before, the one that has would let go (b1)
  writeFileSync(imports, '');
  logs.length = 0;
  let low = false;
  const collected = join(dir, 'run', 'gates', 'tap', 'collected-b2.json');
  const released = await inBatches(dir, suite, units, 'sequential', {
    history: history(),
    memAvailableMb: () => (low && existsSync(collected) ? 0 : 2000),
    heldReserveMb: 100,
    log: (l) => {
      logs.push(l);
      if (l.startsWith('hold  b2')) low = true;
      if (l.startsWith('release')) low = false;
    },
  });
  assert.deepEqual(released.covers, []);
  assert.deepEqual(released.batches.map((b) => [b.code, b.cases]), passed, logs.join('\n'));
  assert.deepEqual(logs.filter((l) => l.startsWith('release')).map((l) => l.split(':')[0]), ['release b2'], logs.join('\n'));
  assert.ok(released.runs[1].heldRssMb !== undefined || process.platform !== 'linux');
  assert.equal(released.runs[2].heldRssMb, undefined);
  assert.deepEqual(readFileSync(imports, 'utf8').split('\n').filter(Boolean).sort(), ['a', 'b', 'c', 'c']);
});
