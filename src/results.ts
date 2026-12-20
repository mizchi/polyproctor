// Test results without a language: one model of test cases, parsers that read it from the formats
// runners already write (TAP, JUnit/xUnit XML, go test2json, CTRF, the JSON of vitest, Playwright
// and e2e), and that read a stream as it comes (TAP and test2json line by line), so that any test
// command's output can be scheduled, reported and compared by the same runner.
//
// A case is named by its suite, its file (the unit the scheduler moves around) when the format
// says it, and its path of names (describe blocks, subtests, Go's t.Run). Statuses are the four
// every format has a word for.

export type Status = 'passed' | 'failed' | 'skipped' | 'todo';

export interface TestCase {
  suite: string;
  /** the unit: a test file, or a Go package; undefined when the format does not say */
  file?: string;
  /** the names from the outermost group to the case */
  name: string[];
  status: Status;
  ms?: number;
  /** epoch ms, when the format says */
  startedAt?: number;
  /** the failure (or skip reason), first line */
  message?: string;
  /** the failure in full: stack, diff, diagnostics */
  details?: string;
  /** what the case printed, when the format keeps it per case */
  output?: string;
  /** set by proctor on a retry's cases: 1 for the first retry (src/executor.ts) */
  attempt?: number;
}

export type Format = 'tap' | 'junit' | 'go-json' | 'libtest' | 'ctrf' | 'vitest-json' | 'playwright-json' | 'e2e-json';
export const FORMATS: Format[] = ['tap', 'junit', 'go-json', 'libtest', 'ctrf', 'vitest-json', 'playwright-json', 'e2e-json'];

/** A parser fed a stream: each push returns the cases that are complete so far. */
export interface StreamParser {
  push(chunk: string): TestCase[];
  end(): TestCase[];
  /**
   * the stream has been quiet a while (src/executor.ts, STREAM_IDLE_MS): what can be told now. TAP: a
   * top-level failure whose diagnostics would have come with it (§85)
   */
  idle?(): TestCase[];
}

/** Whole-document parsers become stream parsers that answer at the end. */
function whole(parse: (text: string) => TestCase[]): StreamParser {
  let buf = '';
  return {
    push(chunk) {
      buf += chunk;
      return [];
    },
    end: () => parse(buf),
  };
}

/** Line-based parsers: complete lines go to the handler, the rest waits for the next chunk. */
function lines(onLine: (line: string) => TestCase[], onEnd: () => TestCase[] = () => [], onIdle?: () => TestCase[]): StreamParser {
  let rest = '';
  return {
    ...(onIdle ? { idle: () => (rest ? [] : onIdle()) } : {}),
    push(chunk) {
      const parts = (rest + chunk).split(/\r?\n/);
      rest = parts.pop()!;
      return parts.flatMap(onLine);
    },
    end() {
      const last = rest ? onLine(rest) : [];
      rest = '';
      return [...last, ...onEnd()];
    },
  };
}

export function parser(format: Format, suite: string, opts: { relative?: (path: string) => string; packages?: Set<string>; cargo?: CargoNames } = {}): StreamParser {
  const rel = opts.relative ?? ((p: string) => p);
  switch (format) {
    case 'tap':
      return tapParser(suite, rel);
    case 'go-json':
      return goJsonParser(suite, opts.packages);
    case 'libtest':
      return libtestParser(suite, rel, opts.cargo);
    case 'junit':
      return whole((t) => parseJunit(t, suite, rel));
    case 'ctrf':
      return whole((t) => parseCtrf(t, suite, rel));
    case 'vitest-json':
      return whole((t) => parseVitestJson(t, suite, rel));
    case 'playwright-json':
      return whole((t) => parsePlaywrightJson(t, suite, rel));
    case 'e2e-json':
      return whole((t) => parseE2eJson(t, suite, rel));
  }
}

export function parseAll(format: Format, text: string, suite: string, opts: { relative?: (path: string) => string } = {}): TestCase[] {
  const p = parser(format, suite, opts);
  return [...p.push(text), ...p.end()];
}

// ---- TAP (13 and 14) ----------------------------------------------------------------------------
//
// Test points `ok N - description # SKIP|TODO reason`, subtests indented by 4 spaces (TAP 14; a
// `# Subtest: name` comment may come before them, and the parent's test point closes them), YAML
// diagnostics indented by 2 more between `---` and `...`. node:test writes `duration_ms`,
// `location` ('file:line:col', on failures and suites only), `error`, `stack` and `failureType`
// there; other producers write other keys, which go to details as they are. `started_at` (ms since
// the epoch, when the test began) is proctor's: src/pytest_proctor.py and src/go-tap.mjs write it.
//
// A group's name and location come after its children, so the cases of a top-level test are held
// until its test point closes it: they take the names of the groups around them, and the file of
// the nearest group that says where it is. The stream gives cases one top-level test at a time.
// A failed group is a case of its own only when it failed by itself (a hook): not when node:test
// says `subtestsFailed`, nor, without a failureType, when one of its children failed.

const TEST_POINT = /^(not ok|ok)\b\s*(\d+)?\s*(?:-\s*)?(.*)$/;

function tapParser(suite: string, rel: (p: string) => string): StreamParser {
  interface Point {
    ok: boolean;
    desc: string;
    directive?: { kind: 'skip' | 'todo'; reason: string };
    depth: number;
    yaml: string[];
    inYaml: boolean;
  }
  interface Held {
    c: TestCase;
    groups: (string | undefined)[];
    leaf: string;
  }
  // names from the `# Subtest:` comments, by depth
  const open: (string | undefined)[] = [];
  // where the children of the group at each depth begin in held
  const starts: (number | undefined)[] = [];
  let held: Held[] = [];
  let pending: Point | undefined;
  let bailed = false;
  // a failure given when the stream went quiet (idle): diagnostics that come after all the same go to its case
  let late: { c: TestCase; yaml?: string[] } | undefined;

  const fileOf = (diag: Record<string, string>) => {
    const location = diag.location !== undefined ? yamlScalar(diag.location) : undefined;
    return location ? rel(location.replace(/:\d+(:\d+)?$/, '').replace(/^file:\/\//, '')) : undefined;
  };
  const release = (): TestCase[] => {
    const out = held.map((h) => ({ ...h.c, name: [...h.groups.map((g) => g ?? '?'), h.leaf] }));
    held = [];
    return out;
  };
  const flush = (): TestCase[] => {
    const p = pending;
    pending = undefined;
    if (!p) return [];
    const d = p.depth;
    const diag = yamlMap(p.yaml);
    const file = fileOf(diag);
    const from = starts[d];
    starts.length = d;
    const inside = from === undefined ? [] : held.slice(from);
    for (const h of inside) {
      h.groups[d] ??= p.desc;
      if (h.c.file === undefined && file) h.c.file = file;
    }
    const failureType = diag.failureType !== undefined ? yamlScalar(diag.failureType) : undefined;
    const isGroup = from !== undefined || diag.type === "'suite'";
    const ownFailure = !p.ok && !p.directive && failureType !== 'subtestsFailed' && (failureType !== undefined || !inside.some((h) => h.c.status === 'failed'));
    if (!isGroup || ownFailure) {
      const status: Status = p.directive?.kind === 'skip' ? 'skipped' : p.directive?.kind === 'todo' ? 'todo' : p.ok ? 'passed' : 'failed';
      const ms = diag.duration_ms !== undefined ? Number(diag.duration_ms) : undefined;
      const startedAt = diag.started_at !== undefined ? Number(diag.started_at) : undefined;
      const message = status === 'failed' ? (diag.error !== undefined ? firstLine(yamlScalar(diag.error)) : firstLine(p.yaml.join('\n'))) : p.directive?.reason || undefined;
      held.push({
        c: {
          suite,
          ...(file ? { file } : {}),
          name: [],
          status,
          ...(ms !== undefined && Number.isFinite(ms) ? { ms } : {}),
          ...(startedAt !== undefined && Number.isFinite(startedAt) && startedAt > 0 ? { startedAt } : {}),
          ...(message ? { message } : {}),
          ...(status === 'failed' && p.yaml.length ? { details: p.yaml.join('\n') } : {}),
        },
        groups: open.slice(0, d),
        leaf: p.desc,
      });
    }
    open.length = d;
    return d === 0 ? release() : [];
  };

  const lateYaml = (raw: string, indent: number, line: string): boolean => {
    if (!late) return false;
    if (!late.yaml) {
      if (line.trim() !== '---' || indent !== 2) return (late = undefined), false;
      late.yaml = [];
      return true;
    }
    if (line.trim() === '...' && indent <= 2) {
      const diag = yamlMap(late.yaml);
      const file = fileOf(diag);
      const ms = diag.duration_ms !== undefined ? Number(diag.duration_ms) : undefined;
      const startedAt = diag.started_at !== undefined ? Number(diag.started_at) : undefined;
      Object.assign(late.c, {
        ...(file && late.c.file === undefined ? { file } : {}),
        ...(ms !== undefined && Number.isFinite(ms) ? { ms } : {}),
        ...(startedAt !== undefined && Number.isFinite(startedAt) && startedAt > 0 ? { startedAt } : {}),
        message: diag.error !== undefined ? firstLine(yamlScalar(diag.error)) : firstLine(late.yaml.join('\n')),
        ...(late.yaml.length ? { details: late.yaml.join('\n') } : {}),
      });
      late = undefined;
      return true;
    }
    late.yaml.push(raw.slice(Math.min(indent, 2)));
    return true;
  };

  return lines(
    (raw) => {
      if (bailed) return [];
      const indent = /^ */.exec(raw)![0].length;
      const line = raw.slice(indent);
      if (lateYaml(raw, indent, line)) return [];
      if (pending?.inYaml) {
        if (line.trim() === '...' && indent <= pending.depth * 4 + 2) {
          // the point is complete: a stream gives its cases now, not at the next line
          return flush();
        }
        pending.yaml.push(raw.slice(Math.min(indent, pending.depth * 4 + 2)));
        return [];
      }
      if (pending && line.trim() === '---' && indent === pending.depth * 4 + 2) {
        pending.inYaml = true;
        return [];
      }
      const depth = Math.floor(indent / 4);
      if (line.startsWith('Bail out!')) {
        bailed = true;
        const out = flush();
        held.push({ c: { suite, name: [], status: 'failed', message: line.replace(/^Bail out!\s*/, '') || 'bailed out' }, groups: open.slice(0, depth), leaf: 'Bail out!' });
        return [...out, ...release()];
      }
      const sub = /^# Subtest:\s*(.*)$/.exec(line);
      if (sub) {
        const out = flush();
        open.length = depth;
        open[depth] = tapUnescape(sub[1]);
        if (depth > 0) starts[depth - 1] ??= held.length;
        return out;
      }
      const m = TEST_POINT.exec(line);
      if (!m) return [];
      const out = flush();
      if (depth > 0) starts[depth - 1] ??= held.length;
      let desc = m[3];
      let directive: Point['directive'];
      const dm = /\s+#\s*(SKIP|TODO)\b\s*(.*)$/i.exec(desc);
      if (dm) {
        directive = { kind: dm[1].toLowerCase() as 'skip' | 'todo', reason: dm[2] };
        desc = desc.slice(0, dm.index);
      }
      desc = tapUnescape(desc).trim() || `test ${m[2] ?? ''}`.trim();
      pending = { ok: m[1] === 'ok', desc, directive, depth, yaml: [], inYaml: false };
      return out;
    },
    () => [...flush(), ...release()],
    // a top-level test that failed by itself (no subtests) and said nothing more: its failure now,
    // not at the next line (which may be a long test away)
    () => {
      if (!pending || pending.ok || pending.directive || pending.inYaml || pending.depth !== 0 || starts[0] !== undefined || bailed) return [];
      const out = flush();
      const c = out.at(-1);
      if (c) late = { c };
      return out;
    },
  );
}

/**
 * A TAP name as written, unescaped: `\#` is `#` and `\\` is a backslash (TAP 14; node's reporter and
 * ppr's write both). Until §95 a backslash stayed doubled, so a test named `a \ b` was not the test
 * its coverage and its --grep named.
 */
const tapUnescape = (s: string) => s.replace(/\\([\\#])/g, '$1');

/** The top-level keys of a small YAML block, as strings (enough for TAP diagnostics). */
function yamlMap(ls: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  let key: string | undefined;
  for (const l of ls) {
    const m = /^([A-Za-z_][\w-]*):\s?(.*)$/.exec(l);
    if (m) {
      key = m[1];
      out[key] = m[2];
    } else if (key && /^\s/.test(l) && (out[key] === '|-' || out[key] === '|' || out[key] === '>-' || out[key] === '' || out[key].startsWith('|'))) {
      out[key] = out[key] && !out[key].startsWith('|') && !out[key].startsWith('>') ? `${out[key]}\n${l.trim()}` : l.trim();
    }
  }
  return out;
}

/** a YAML scalar as written on one line: quotes removed ('' is a quote inside single quotes) */
function yamlScalar(v: string): string {
  const t = v.trim();
  if (t.length >= 2 && t[0] === "'" && t.endsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
  if (t.length >= 2 && t[0] === '"' && t.endsWith('"')) {
    try {
      return JSON.parse(t);
    } catch {
      return t.slice(1, -1);
    }
  }
  return t;
}

const firstLine = (s: string) => s.split('\n').find((l) => l.trim())?.trim();

// ---- cargo test (libtest) -----------------------------------------------------------------------
//
// cargo test's output with its stderr on the same stream (2>&1): cargo says which test binary runs
// next (`     Running unittests src/lib.rs (target/debug/deps/x-1a2b)`, `     Running tests/api.rs
// (...)`), then libtest writes `test path::name ... ok|FAILED|ignored`, the captured output of the
// failures (`---- path::name stdout ----`), and `test result: ... finished in 0.52s`. The binary's
// source is the case's file (the unit); the module path, split at ::, its names. Stable libtest
// gives no time per test (the unit's time is the binary's "finished in"); its JSON events
// (`--format json --report-time`, unstable: RUSTC_BOOTSTRAP=1 on stable) do, and are read too.
// A failed case waits for its binary's result line, which comes after its captured output, so that it
// carries the panic message; a passing one is out as soon as libtest says so.

const CARGO_RUNNING = /^\s*Running (?:unittests )?(.+?) \(([^)]*)\)\s*$/;
// a name, then what libtest and rustdoc say of the test (should panic, compile fail), then its result
// (`<0.012s>` as --report-time writes it; ` @<ms since the epoch>` inside it, when it started: src/cargo-each.mjs)
const LIBTEST_LINE = /^test (.+?)(?: - (?:should panic|compile fail|compile|no_run))* \.\.\. (ok|FAILED|ignored|failed)(?:, (.*?))?(?: <([\d.]+)s(?: @(\d+))?>)?$/;
/** a doc test's name (rustdoc's: its file, the item, its line), one name: its :: are the item's */
const DOC_TEST = /^.+?\.rs - .* \(line \d+\)$/;
const LIBTEST_RESULT = /^test result: (ok|FAILED)\. .*finished in ([\d.]+)s/;

/** the binary times of a cargo test output: source file -> ms of libtest's "finished in" */
export function libtestBinaryTimes(text: string): Map<string, { ms: number; ok: boolean }> {
  const out = new Map<string, { ms: number; ok: boolean }>();
  let file: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const r = CARGO_RUNNING.exec(line);
    if (r) file = r[1];
    const m = LIBTEST_RESULT.exec(line);
    if (m && file) {
      const prev = out.get(file);
      out.set(file, { ms: (prev?.ms ?? 0) + Number(m[2]) * 1000, ok: (prev?.ok ?? true) && m[1] === 'ok' });
    }
  }
  return out;
}

/**
 * The units of cargo test's own words, where they are not its paths (a workspace's members: cargo
 * names a binary's source from its package): unit(source, binary) of a Running line (undefined: the
 * path as cargo says it), doc(crate) of a Doc-tests line (the library's; undefined: doc tests that
 * are not the batch's, nothing of them is read). plain(binary): a binary without libtest, whose output
 * is not read (what it was comes after the run).
 */
export interface CargoNames {
  unit(source: string, binary: string): string | undefined;
  doc(crate: string): string | undefined;
  plain?(binary: string): boolean;
}

function libtestParser(suite: string, rel: (p: string) => string, cargo?: CargoNames): StreamParser {
  let file: string | undefined;
  // a binary without libtest, or doc tests that are not the batch's: nothing to read until the next
  let away = false;
  const held: TestCase[] = [];
  let capture: { name: string; text: string[] } | undefined;
  const captured = new Map<string, string>();
  const names = (path: string) => (DOC_TEST.test(path) ? [path] : path.split('::'));
  const flush = (): TestCase[] => {
    const out = held.splice(0).map((c) => {
      const text = captured.get(c.name.join('::'));
      if (!text) return c;
      const panic = /panicked at [^\n]*:\n([^\n]+)/.exec(text)?.[1] ?? firstLine(text);
      return { ...c, ...(panic ? { message: panic.trim() } : {}), details: text };
    });
    captured.clear();
    return out;
  };
  const json = (line: string): TestCase[] => {
    let e: { type?: string; event?: string; name?: string; exec_time?: number; stdout?: string; message?: string };
    try {
      e = JSON.parse(line);
    } catch {
      return [];
    }
    if (e.type !== 'test' || !e.name || e.event === 'started') return [];
    const status: Status = e.event === 'ok' ? 'passed' : e.event === 'ignored' ? 'skipped' : 'failed';
    const text = e.stdout ?? '';
    const panic = /panicked at [^\n]*:\n([^\n]+)/.exec(text)?.[1];
    return [{ suite, ...(file ? { file } : {}), name: names(e.name), status, ...(e.exec_time !== undefined ? { ms: e.exec_time * 1000 } : {}), ...(status === 'failed' ? { message: (panic ?? e.message ?? firstLine(text) ?? 'failed').trim(), details: text } : e.message ? { message: e.message } : {}) }];
  };
  return lines(
    (line) => {
      const r = CARGO_RUNNING.exec(line);
      if (r) {
        const out = flush();
        file = cargo?.unit(r[1], r[2]) ?? rel(r[1]);
        away = !!cargo?.plain?.(r[2]);
        return out;
      }
      const d = cargo && /^\s*Doc-tests (\S+)$/.exec(line);
      if (d) {
        const out = flush();
        const lib = cargo.doc(d[1]);
        away = lib === undefined;
        if (lib !== undefined) file = lib;
        return out;
      }
      if (away) return [];
      if (line.startsWith('{')) return json(line);
      const head = /^---- (.+?) stdout ----$/.exec(line);
      if (head) {
        if (capture) captured.set(capture.name, capture.text.join('\n').trim());
        capture = { name: head[1], text: [] };
        return [];
      }
      if (capture) {
        if (line === 'failures:' || line.startsWith('test result:')) {
          captured.set(capture.name, capture.text.join('\n').trim());
          capture = undefined;
        } else {
          capture.text.push(line);
          return [];
        }
      }
      if (LIBTEST_RESULT.test(line)) return flush();
      const m = LIBTEST_LINE.exec(line);
      if (!m) return [];
      const status: Status = m[2] === 'ok' ? 'passed' : m[2] === 'ignored' ? 'skipped' : 'failed';
      const c: TestCase = { suite, ...(file ? { file } : {}), name: names(m[1]), status, ...(m[4] ? { ms: Number(m[4]) * 1000 } : {}), ...(m[5] ? { startedAt: Number(m[5]) } : {}), ...(status === 'skipped' && m[3] ? { message: m[3] } : {}) };
      if (status === 'failed') {
        held.push(c);
        return [];
      }
      return [c];
    },
    () => {
      if (capture) captured.set(capture.name, capture.text.join('\n').trim());
      capture = undefined;
      return flush();
    },
  );
}

// ---- go test -json (test2json) ------------------------------------------------------------------

// A test with subtests (t.Run) ends after them and fails when one does: it is a group, and a case
// of its own only when it failed by itself. A package that fails without a failed test (its binary
// did not build, TestMain's exit code, os.Exit in a test) is a failed case of its own, named after
// the package; a test that started and has no result when its package ends did not finish (skipped).
// A package of asked (its case asked for again, on a retry) is a case when it passes too.
function goJsonParser(suite: string, asked = new Set<string>()): StreamParser {
  const output = new Map<string, string[]>();
  // parents (package + test) whose subtests ended, and whether one failed
  const parents = new Map<string, boolean>();
  // by package: its own output, the build's, the top-level tests that started and have no result, whether one failed
  const pkgs = new Map<string, { out: string[]; started: Set<string>; ran: boolean; failed: boolean }>();
  const builds = new Map<string, string[]>();
  const pkg = (p: string) => pkgs.get(p) ?? pkgs.set(p, { out: [], started: new Set(), ran: false, failed: false }).get(p)!;
  return lines((line) => {
    if (!line.startsWith('{')) return [];
    let e: { Action: string; Package?: string; Test?: string; Elapsed?: number; Output?: string; Time?: string; ImportPath?: string; FailedBuild?: string };
    try {
      e = JSON.parse(line);
    } catch {
      return [];
    }
    if (e.Action === 'build-output' && e.ImportPath) {
      builds.set(e.ImportPath, [...(builds.get(e.ImportPath) ?? []), e.Output ?? '']);
      return [];
    }
    if (!e.Package) return [];
    if (!e.Test) {
      const p = pkg(e.Package);
      if (e.Action === 'output') p.out.push(e.Output ?? '');
      if (e.Action !== 'pass' && e.Action !== 'fail' && e.Action !== 'skip') return [];
      pkgs.delete(e.Package);
      const ms = (e.Elapsed ?? 0) * 1000;
      const at = e.Time ? { startedAt: Date.parse(e.Time) - ms } : {};
      // go test -json does not say the binary's exit status; the go adapter's -exec does, as go test
      // says it without -json (its line goes to the package, or to the test it ended in)
      const outs = [...p.out, ...[...p.started].flatMap((t) => output.get(`${e.Package}\u0000${t}`) ?? [])];
      const status = outs.map((o) => /^exit status (\d+)\n?$/.exec(o)?.[1]).find(Boolean);
      const exited = status ? `the test binary exited with status ${status}` : undefined;
      const unfinished: TestCase[] = [...p.started].map((t) => {
        const text = (output.get(`${e.Package}\u0000${t}`) ?? []).join('');
        output.delete(`${e.Package}\u0000${t}`);
        return { suite, file: e.Package, name: [t], status: 'skipped', ms: 0, message: `the test did not finish${exited ? `: ${exited}` : ''}`, ...at, ...(text ? { output: text } : {}) };
      });
      if (e.Action === 'pass' && asked.has(e.Package)) return [...unfinished, { suite, file: e.Package, name: [e.Package], status: 'passed', ms, ...at }];
      if (e.Action !== 'fail' || p.failed) return unfinished;
      const text = (e.FailedBuild ? (builds.get(e.FailedBuild) ?? []) : []).join('') + p.out.join('');
      const said = text.split('\n').filter((l) => l && !/^(FAIL|ok|PASS)\b|^# |^exit status \d+$/.test(l));
      const ended = p.started.size ? `during ${[...p.started].at(-1)}` : p.ran ? 'after its tests ran' : 'before its tests ran';
      const message = e.FailedBuild ? (said.find((l) => /\.go:\d+:\d+: /.test(l)) ?? said[0] ?? 'the package did not build') : exited ? `${exited} ${ended}` : (said.at(-1) ?? `the test binary failed ${ended}`);
      return [...unfinished, { suite, file: e.Package, name: [e.Package], status: 'failed', ms, ...at, message, details: text, ...(text ? { output: text } : {}) }];
    }
    const key = `${e.Package}\u0000${e.Test}`;
    const top = !e.Test.includes('/');
    if (top && e.Action === 'run') {
      pkg(e.Package).started.add(e.Test);
      pkg(e.Package).ran = true;
    }
    if (e.Action === 'output') {
      const o = output.get(key) ?? [];
      o.push(e.Output ?? '');
      output.set(key, o);
      return [];
    }
    if (e.Action !== 'pass' && e.Action !== 'fail' && e.Action !== 'skip') return [];
    const out = output.get(key) ?? [];
    output.delete(key);
    const text = out.join('');
    const ms = (e.Elapsed ?? 0) * 1000;
    const status: Status = e.Action === 'pass' ? 'passed' : e.Action === 'skip' ? 'skipped' : 'failed';
    if (top) pkg(e.Package).started.delete(e.Test);
    if (status === 'failed') pkg(e.Package).failed = true;
    const message = status !== 'passed' ? firstLine(text.split('\n').filter((l) => !/^\s*(=== |--- )/.test(l)).join('\n')) : undefined;
    const slash = e.Test.lastIndexOf('/');
    if (slash > 0) {
      const parent = `${e.Package}\u0000${e.Test.slice(0, slash)}`;
      parents.set(parent, (parents.get(parent) ?? false) || status === 'failed');
    }
    if (parents.has(key)) {
      const childFailed = parents.get(key)!;
      parents.delete(key);
      if (status !== 'failed' || childFailed) return [];
    }
    return [
      {
        suite,
        file: e.Package,
        name: e.Test.split('/'),
        status,
        ms,
        ...(e.Time ? { startedAt: Date.parse(e.Time) - ms } : {}),
        ...(message ? { message } : {}),
        ...(status === 'failed' ? { details: text } : {}),
        ...(text ? { output: text } : {}),
      },
    ];
  });
}

// ---- JUnit / xUnit XML --------------------------------------------------------------------------
//
// <testsuites><testsuite name file?><testcase classname name time file?>(<failure message>|<error>|
// <skipped message>)?<system-out/></testcase></testsuite></testsuites>, as pytest, Maven Surefire,
// Gradle, cargo-nextest, go-junit-report, Playwright, vitest and node:test write it. There is no
// one schema, so the rules are a compromise:
//  - the unit is the testcase's `file`, else its testsuite's, else a testsuite named like a path
//    (vitest, Playwright, go-junit-report), else a classname that is a Java class (Surefire);
//  - a testsuite's name is a group of the case (node:test writes describe blocks as nested
//    testsuites) unless it names the file or the class, or the report says where its files are
//    (then the outer testsuite is the tool: pytest writes "pytest");
//  - a classname with a dot is a group (a Python module's class), less the module of the file;
//    one without (node:test's "test") is not.

interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

export function parseXml(xml: string): XmlNode {
  const root: XmlNode = { tag: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([\w:.-]+)\s*>|<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  for (const m of xml.matchAll(re)) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2]) {
      if (stack.length > 1 && top.tag === m[2]) stack.pop();
    } else if (m[3]) {
      const attrs: Record<string, string> = {};
      for (const a of (m[4] ?? '').matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = unescapeXml(a[2] ?? a[3] ?? '');
      const node: XmlNode = { tag: m[3], attrs, children: [], text: '' };
      top.children.push(node);
      if (!m[5]) stack.push(node);
    } else if (m[6] !== undefined) top.text += unescapeXml(m[6]);
  }
  return root;
}

const unescapeXml = (s: string) =>
  s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_, e: string) =>
    e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'amp' ? '&' : e === 'quot' ? '"' : e === 'apos' ? "'" : String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))),
  );

const pathLike = (s: string) => !/\s/.test(s) && (/[\\/]/.test(s) || /\.(?:[cm]?[jt]sx?|py|go|rb|rs|java|kt|cs|php|swift|exs?|feature)$/.test(s));
const javaClass = (s: string) => /^(?:[a-z_][\w]*\.)+[A-Z][\w$]*$/.test(s);
const pyModule = (s: string) => /^(?:[a-z_]\w*\.)+[a-z_]\w*$/.test(s);
/** tests/test_price.py -> tests.test_price: the classname pytest gives a module */
const moduleOf = (file: string) => file.replace(/\.[^./\\]+$/, '').replace(/[\\/]/g, '.');

export function parseJunit(xml: string, suite: string, rel: (p: string) => string = (p) => p): TestCase[] {
  const out: TestCase[] = [];
  const root = parseXml(xml);
  const filesSaid = /<testcase\b[^>]*\bfile=/.test(xml);
  const walk = (n: XmlNode, groups: string[], file: string | undefined, depth: number) => {
    if (n.tag === 'testcase') {
      const cls = n.attrs.classname;
      // without a file: a Java class names its file, a dotted lowercase name a module (pytest's xunit2: tests.test_price)
      const f = n.attrs.file ?? file ?? (cls && javaClass(cls) ? cls : cls && pyModule(cls) ? cls.replace(/\./g, '/') : undefined);
      const fail = n.children.find((c) => c.tag === 'failure' || c.tag === 'error');
      const skip = n.children.find((c) => c.tag === 'skipped');
      const status: Status = fail ? 'failed' : skip ? (skip.attrs.type === 'todo' ? 'todo' : 'skipped') : 'passed';
      const sysout = n.children.filter((c) => c.tag === 'system-out').map((c) => c.text).join('');
      const skipMessage = skip?.attrs.message && skip.attrs.message !== 'true' ? skip.attrs.message : undefined;
      const message = fail ? (fail.attrs.message || firstLine(fail.text)) : skipMessage;
      let clsGroup: string[] = [];
      if (cls && cls !== f && cls.includes('.') && !(f && moduleOf(f) === cls) && !(f && cls.replace(/\./g, '/') === f)) {
        const mod = f ? moduleOf(f) : '';
        clsGroup = [mod && cls.startsWith(`${mod}.`) ? cls.slice(mod.length + 1) : cls];
      }
      out.push({
        suite,
        ...(f ? { file: pathLike(f) ? rel(f) : f } : {}),
        // the JS runners put the describe path in the name: Playwright joins it with ' › ', vitest with ' > '
        name: [...groups.filter((g) => g !== cls && g !== f), ...clsGroup, ...(cls && pathLike(cls) ? (n.attrs.name ?? '').split(/ › | > /) : [n.attrs.name ?? '(unnamed)'])],
        status,
        ...(n.attrs.time !== undefined && n.attrs.time !== '' ? { ms: Number(n.attrs.time) * 1000 } : {}),
        ...(message ? { message } : {}),
        ...(fail ? { details: fail.text.trim() } : {}),
        ...(sysout ? { output: sysout } : {}),
      });
      return;
    }
    if (n.tag === 'testsuite') {
      const name = n.attrs.name;
      const named = name && pathLike(name) ? name : undefined;
      const f = n.attrs.file ?? file ?? named;
      const isGroup = !!name && !named && name !== n.attrs.file && !(depth === 0 && filesSaid);
      for (const c of n.children) walk(c, isGroup ? [...groups, name] : groups, f, depth + 1);
      return;
    }
    for (const c of n.children) walk(c, groups, file, depth);
  };
  walk(root, [], undefined, 0);
  return out;
}

// ---- CTRF (Common Test Report Format, ctrf.io) --------------------------------------------------

export function parseCtrf(text: string, suite: string, rel: (p: string) => string = (p) => p): TestCase[] {
  const r = JSON.parse(text) as { results: { tests: { name: string; status: string; duration?: number; start?: number; filePath?: string; suite?: string | string[]; message?: string; trace?: string; stdout?: string[] }[] } };
  const st = (s: string): Status => (s === 'passed' ? 'passed' : s === 'skipped' || s === 'pending' ? 'skipped' : s === 'other' ? 'todo' : 'failed');
  return r.results.tests.map((t) => ({
    suite,
    ...(t.filePath ? { file: rel(t.filePath) } : {}),
    name: [...(Array.isArray(t.suite) ? t.suite : t.suite ? t.suite.split(/\s*>\s*/) : []), t.name],
    status: st(t.status),
    ...(t.duration !== undefined ? { ms: t.duration } : {}),
    ...(t.start ? { startedAt: t.start } : {}),
    ...(t.message ? { message: t.message } : {}),
    ...(t.trace ? { details: t.trace } : {}),
    ...(t.stdout?.length ? { output: t.stdout.join('\n') } : {}),
  }));
}

// ---- the runners' own JSON ----------------------------------------------------------------------

export function parseVitestJson(text: string, suite: string, rel: (p: string) => string = (p) => p): TestCase[] {
  const r = JSON.parse(text) as { testResults: { name: string; startTime?: number; assertionResults: { ancestorTitles: string[]; title: string; status: string; duration?: number; failureMessages?: string[] }[] }[] };
  return r.testResults.flatMap((f) =>
    f.assertionResults.map((a) => {
      const status: Status = a.status === 'passed' ? 'passed' : a.status === 'failed' ? 'failed' : a.status === 'todo' ? 'todo' : 'skipped';
      const fm = a.failureMessages ?? [];
      return {
        suite,
        file: rel(f.name),
        name: [...a.ancestorTitles, a.title],
        status,
        ...(a.duration !== undefined && a.duration !== null ? { ms: a.duration } : {}),
        // the file's tests began here (its import and collection before), the unit's start (§74)
        ...(f.startTime && f.startTime > 0 ? { startedAt: f.startTime } : {}),
        ...(fm.length ? { message: firstLine(fm[0]), details: fm.join('\n') } : {}),
      };
    }),
  );
}

export function parsePlaywrightJson(text: string, suite: string, rel: (p: string) => string = (p) => p): TestCase[] {
  const r = JSON.parse(text);
  const out: TestCase[] = [];
  const walk = (s: any, groups: string[]) => {
    for (const sp of s.specs ?? [])
      for (const t of sp.tests ?? []) {
        const results = t.results ?? [];
        const last = results[results.length - 1];
        const status: Status = t.status === 'skipped' ? 'skipped' : t.status === 'expected' || t.status === 'flaky' ? 'passed' : 'failed';
        const err = last?.error ?? last?.errors?.[0];
        out.push({
          suite,
          file: rel(sp.file ? (r.config?.rootDir ? `${r.config.rootDir}/${sp.file}` : sp.file) : s.file),
          name: [...groups, ...(t.projectName ? [] : []), sp.title],
          status,
          ms: results.reduce((a: number, x: any) => a + (x.duration ?? 0), 0),
          ...(results[0]?.startTime ? { startedAt: Date.parse(results[0].startTime) } : {}),
          ...(err?.message ? { message: firstLine(stripAnsi(err.message)), details: stripAnsi(err.stack ?? err.message) } : {}),
        });
      }
    for (const c of s.suites ?? []) walk(c, s.file && !groups.length && c.title === s.title ? groups : [...groups, c.title]);
  };
  for (const s of r.suites ?? []) walk(s, []);
  return out;
}

export function parseE2eJson(text: string, suite: string, rel: (p: string) => string = (p) => p): TestCase[] {
  const r = JSON.parse(text).run;
  return (r.results as any[])
    .filter((x) => x.selected !== false)
    .map((x) => {
      const attempts = (x.attempts ?? []) as any[];
      const status: Status = x.status === 'passed' ? 'passed' : x.status === 'skipped' ? 'skipped' : 'failed';
      const err = attempts[attempts.length - 1]?.error;
      return {
        suite,
        file: rel(x.file),
        name: Array.isArray(x.titlePath) && x.titlePath.length ? x.titlePath : [x.title ?? x.name ?? x.testId ?? x.file],
        status,
        ms: attempts.reduce((a, t) => a + (t.durationMs ?? 0), 0),
        ...(attempts[0]?.startedAt ? { startedAt: Date.parse(attempts[0].startedAt) } : {}),
        ...(err ? { message: firstLine(String(err.message ?? err)) } : {}),
      };
    });
}

// the colours of a runner's messages: SGR escapes, which begin with ESC
// oxlint-disable-next-line no-control-regex
const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, '');

// ---- from cases to the scheduler's units ---------------------------------------------------------

/** Cases grouped into units (files): the time of a unit is the sum of its cases, unless told. */
export function unitsOf(cases: TestCase[], fallbackUnit?: string): { path: string; ms: number; ok: boolean; startedAt?: number }[] {
  const acc = new Map<string, { path: string; ms: number; ok: boolean; startedAt?: number }>();
  for (const c of cases) {
    const path = c.file ?? fallbackUnit;
    if (path === undefined) continue;
    const prev = acc.get(path) ?? { path, ms: 0, ok: true };
    prev.ms += c.ms ?? 0;
    prev.ok &&= c.status !== 'failed';
    if (c.startedAt !== undefined) prev.startedAt = Math.min(prev.startedAt ?? Infinity, c.startedAt);
    acc.set(path, prev);
  }
  return [...acc.values()];
}
