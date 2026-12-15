"""pytest plugin for proctor: TAP 14 on stdout, one test point as soon as each test ends.

    PYTHONPATH=<proctor>/src python3 -m pytest -p no:terminal -p pytest_proctor tests/

pytest's JUnit XML is written when the session ends, so the orchestrator would learn of a failure
only then; this writes each test when its teardown is done, with what src/results.ts reads from
node:test's TAP: duration_ms, location (file:line:col), error and stack. A test in a class is a
subtest of a group named after the class, so that its names are [Class, test], as in the JUnit
report (xunit1). Setup, call and teardown add up to one point: it fails if one of them failed, and
is skipped if setup or call skipped. The terminal reporter is off (-p no:terminal): its dots would
land in the stream.

A file that cannot be collected (a syntax error, an import that fails) is a failed test point named
after the file. Then, as pytest does, the session stops before any test runs (unless its
configuration says --continue-on-collection-errors), and each test it collected is a skipped point
that says so (the test did not run: N errors during collection). A file skipped whole (a
module-level skip, importorskip) is a skipped point. A node id is split at the :: outside the brackets
of its parameters (test_x[a::b] is one name).

    python3 -m pytest --collect-only -p no:cacheprovider -p no:terminal -p pytest_proctor --proctor-files

prints the files pytest collects, one per line, as its configuration has them (testpaths,
python_files, collect_ignore, conftest.py), those that fail to collect too: proctor's discovery.

With PROCTOR_COVERAGE=<file>: the lines each test runs, as LCOV with a record per test (TN: its node id)
in that file (src/coverage.ts, lcov). On Python 3.12+ they come from sys.monitoring: a LINE event
per line and context, disabled once seen until the context changes (about half the cost of
coverage.py's tracer); before 3.12, or with PROCTOR_COVERAGE_TRACER=coverage.py, from coverage.py's
dynamic contexts. Both give the same records. Coverage starts when the plugin loads, before
conftest.py, and each test's setup, call and teardown run in a context of its own; what runs on
import (no test's) goes to every test, but the headers of the functions at the top of each file and
of the methods of its classes (their decorators and def line): those run for every test whether it
calls the function or not. The statements coverage.py finds in a file are its DA lines.
PROCTOR_COVERAGE_SOURCE: the directory to measure (default the cwd). The files a test opens for reading
(an audit hook on open: data, fixtures; not Python code, not the interpreter's or an installed
package's) are RD: lines of
its record, absolute paths (a proctor extension of LCOV: src/coverage.ts); those opened on import go to
every test.
"""

import ast
import json
import os
import sys

import pytest

# the batches of a suite stop as one pytest does when a file of another batch does not collect
# (PROCTOR_GATE, src/pytest_gate.py)
pytest_plugins = ["pytest_gate"]

_out = sys.__stdout__
_count = 0
_state = {}


def _yaml_string(s):
    return json.dumps(s)


def _emit(lines):
    _out.write("\n".join(lines) + "\n")
    _out.flush()


class _Monitor:
    """Lines per test with sys.monitoring (Python 3.12+), in place of coverage.py's tracer: a line
    reports once and is disabled until the next context restarts the events, so a test costs a
    callback per line it runs, not per execution (coverage.py's sysmon core does not keep contexts
    apart, its C tracer is a call per line run: twice the time of a test here, enough for a test with
    a time budget to miss it under load)."""

    def __init__(self, source):
        m = sys.monitoring
        self.prefix = os.path.join(os.path.abspath(source), "")
        self.contexts = {}
        self.current = self.contexts.setdefault("", {})
        self.tool = next(t for t in (m.COVERAGE_ID, 3, 4, 5) if m.get_tool(t) is None)
        m.use_tool_id(self.tool, "proctor")
        self._disable = m.DISABLE
        self._on = True
        m.register_callback(self.tool, m.events.LINE, self._line)
        m.set_events(self.tool, m.events.LINE)
        # a session that ends early (a usage error) never writes: the events stop at exit all the same
        import atexit

        atexit.register(self.stop)

    def _line(self, code, line):
        f = code.co_filename
        if f.startswith(self.prefix):
            s = self.current.get(f)
            if s is None:
                s = self.current[f] = set()
            s.add(line)
        return self._disable

    def switch_context(self, context):
        self.current = self.contexts.setdefault(context, {})
        sys.monitoring.restart_events()

    def stop(self):
        if not self._on:
            return
        self._on = False
        m = sys.monitoring
        m.set_events(self.tool, 0)
        m.register_callback(self.tool, m.events.LINE, None)
        m.free_tool_id(self.tool)

    def lines(self):
        """{file: {line: contexts}}, as coverage.py's contexts_by_lineno"""
        out = {}
        for c, files in self.contexts.items():
            for f, ls in files.items():
                by = out.setdefault(f, {})
                for l in ls:
                    by.setdefault(l, set()).add(c)
        return out


_cov = None
_mon = None
_tests = []
# the files opened for reading, by context (a test's node id, "" between tests)
_reads = {}
_context = [""]
_CODE = (".py", ".pyc", ".pyd", ".so", ".pth")


def _audit(event, args):
    if event != "open":
        return
    try:
        path, mode, flags = args
        if isinstance(path, int):
            return
        path = os.fsdecode(os.fspath(path))
        # for reading a file that is there: not one it creates or truncates (an output, a temporary file)
        if mode is None:
            if flags is not None and (flags & os.O_ACCMODE == os.O_WRONLY or flags & (os.O_CREAT | os.O_TRUNC)):
                return
        elif "r" not in mode:
            return
        if path.endswith(_CODE) or "__pycache__" in path or "-packages" + os.sep in path:
            return
        path = os.path.abspath(path)
        if path.startswith(_prefixes):
            return
        s = _reads.get(_context[0])
        if s is None:
            s = _reads[_context[0]] = set()
        s.add(path)
    except Exception:
        pass


if os.environ.get("PROCTOR_COVERAGE"):
    # the interpreter's own files are no test's data
    _prefixes = tuple({os.path.join(p, "") for p in (sys.prefix, sys.base_prefix, sys.exec_prefix, sys.base_exec_prefix)})
    sys.addaudithook(_audit)
    _source = os.environ.get("PROCTOR_COVERAGE_SOURCE") or os.getcwd()
    if hasattr(sys, "monitoring") and not os.environ.get("PROCTOR_COVERAGE_TRACER") == "coverage.py":
        _mon = _Monitor(_source)
    else:
        import coverage

        _cov = coverage.Coverage(data_file=None, source=[_source], config_file=False)
        _cov.start()


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_protocol(item, nextitem):
    tracer = _mon or _cov
    if tracer is None:
        yield
        return
    _tests.append(item.nodeid)
    tracer.switch_context(item.nodeid)
    _context[0] = item.nodeid
    try:
        yield
    finally:
        tracer.switch_context("")
        _context[0] = ""


def _headers(path):
    """the lines of the headers of the functions at the top of a file and of the methods of its classes: decorators to the line before the body"""
    try:
        tree = ast.parse(open(path, encoding="utf-8").read())
    except (OSError, SyntaxError, ValueError):
        return set()
    out = set()

    def walk(body):
        for node in body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                start = min([d.lineno for d in node.decorator_list] + [node.lineno])
                end = node.body[0].lineno - 1 if node.body[0].lineno > node.lineno else node.lineno
                out.update(range(start, end + 1))
            elif isinstance(node, ast.ClassDef):
                walk(node.body)

    walk(tree.body)
    return out


def _write_coverage(path):
    if _mon is not None:
        _mon.stop()
        measured = _mon.lines()
        import coverage

        # coverage.py for the statements of a file only (its parser), measuring nothing
        analysis = coverage.Coverage(data_file=None, config_file=False)
    else:
        _cov.stop()
        data = _cov.get_data()
        measured = {f: data.contexts_by_lineno(f) for f in data.measured_files()}
        analysis = _cov
    per_test = {t: {} for t in _tests}
    statements = {}
    for f in sorted(measured):
        try:
            statements[f] = sorted(analysis.analysis2(f)[1])
        except Exception:
            continue
        by_line = measured[f]
        on_import = {l for l, cs in by_line.items() if "" in cs} - _headers(f)
        for t in per_test:
            per_test[t][f] = set(on_import)
        for l, cs in by_line.items():
            for c in cs:
                if c in per_test:
                    per_test[c][f].add(l)
    out = []
    on_load = {r for r in _reads.get("", set()) if os.path.isfile(r)}
    for t, files in per_test.items():
        out.append(f"TN:{t}")
        out.extend(f"RD:{r}" for r in sorted(on_load | {r for r in _reads.get(t, set()) if os.path.isfile(r)}))
        for f, lines in files.items():
            if lines.isdisjoint(statements[f]):
                continue
            out.append(f"SF:{f}")
            out.extend(f"DA:{l},{1 if l in lines else 0}" for l in statements[f])
            out.append("end_of_record")
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(out) + "\n")


def pytest_addoption(parser):
    parser.addoption("--proctor-files", action="store_true", help="print the files pytest collects and stop (proctor's discovery)")


_config = [None]


def pytest_configure(config):
    _config[0] = config


def _listing(config):
    return config.getoption("proctor_files", False)


def pytest_sessionstart(session):
    if not _listing(session.config):
        _emit(["TAP version 14"])


_files = set()


def pytest_collectreport(report):
    """a file's collection: its errors and its skip are test points of the file (no test of it runs)"""
    if not report.nodeid or "::" in report.nodeid:
        return
    _files.add(report.nodeid)
    if report.passed or not report.nodeid.endswith(".py") or _listing(_config[0]):
        return
    global _count
    _count += 1
    location = f"{report.nodeid}:1:1"
    if report.skipped:
        lr = report.longrepr
        reason = (lr[2] if isinstance(lr, tuple) and len(lr) == 3 else str(lr)).replace("Skipped: ", "", 1).replace("#", "\\#").replace("\n", " ")
        _emit([f"ok {_count} - {report.nodeid} # SKIP {reason}".rstrip(), "  ---", f"  location: {_yaml_string(location)}", "  ..."])
        return
    text = report.longreprtext or "the file could not be collected"
    first = next((l[1:].strip() for l in text.splitlines() if l.startswith("E ")), None) or text.strip().splitlines()[-1]
    _emit([f"not ok {_count} - {report.nodeid}", "  ---", f"  location: {_yaml_string(location)}", f"  error: {_yaml_string(first)}", "  stack: |-", *("    " + l for l in text.splitlines()), "  ..."])


def pytest_collection_finish(session):
    if _listing(session.config):
        files = sorted(_files | {i.nodeid.split("::")[0] for i in session.items})
        _emit([f for f in files if f.endswith(".py")])
        # listed: whether some fail to collect or not (their runs say so)
        pytest.exit("listed", returncode=0)


def _split_nodeid(nodeid):
    """a node id's file and names: :: outside the brackets of a parameter set"""
    parts, depth, cur, i = [], 0, "", 0
    while i < len(nodeid):
        c = nodeid[i]
        if c == "[":
            depth += 1
        elif c == "]" and depth:
            depth -= 1
        if depth == 0 and nodeid.startswith("::", i):
            parts.append(cur)
            cur = ""
            i += 2
            continue
        cur += c
        i += 1
    parts.append(cur)
    return parts


def pytest_runtest_logreport(report):
    st = _state.setdefault(report.nodeid, {"ms": 0.0, "status": "passed", "longrepr": None, "skip": None})
    st["ms"] += (report.duration or 0) * 1000
    if report.failed and st["status"] != "failed":
        st["status"] = "failed"
        st["longrepr"] = report.longreprtext
    elif report.skipped and st["status"] == "passed" and report.when in ("setup", "call"):
        st["status"] = "skipped"
        lr = report.longrepr
        st["skip"] = lr[2] if isinstance(lr, tuple) and len(lr) == 3 else str(lr)
    if report.when != "teardown":
        return
    del _state[report.nodeid]
    _ran.add(report.nodeid)
    _point(report.nodeid, report.location[1], st["status"], st["ms"], st["skip"], st["longrepr"])


def _point(nodeid, lineno, status, ms, skip, longrepr):
    """a test's point: in its class's group (and the groups around it), as node:test writes a subtest"""
    parts = _split_nodeid(nodeid)
    file, names = parts[0], parts[1:]
    location = f"{file}:{(lineno or 0) + 1}:1"
    global _count
    _count += 1
    ok = status != "failed"
    directive = ""
    if status == "skipped":
        reason = (skip or "").replace("Skipped: ", "", 1).replace("#", "\\#").replace("\n", " ")
        directive = f" # SKIP {reason}" if reason else " # SKIP"
    yaml = [f"duration_ms: {round(ms, 3)}", f"location: {_yaml_string(location)}"]
    if status == "failed":
        text = longrepr or "failed"
        first = next((l[1:].strip() for l in text.splitlines() if l.startswith("E ")), None) or text.strip().splitlines()[-1]
        yaml.append(f"error: {_yaml_string(first)}")
        yaml.append("stack: |-")
        yaml.extend("  " + l for l in text.splitlines())
    name = names[-1] if names else file
    groups = names[:-1]
    # a test in a class (or nested classes): subtests, the outermost group the test point at the top
    ind = "    " * len(groups)
    lines = []
    for depth, g in enumerate(groups):
        lines.append("    " * depth + f"# Subtest: {g}")
    lines.append(f"{ind}{'ok' if ok else 'not ok'} 1 - {name}{directive}")
    lines.append(f"{ind}  ---")
    lines.extend(f"{ind}  {y}" for y in yaml)
    lines.append(f"{ind}  ...")
    for depth in range(len(groups) - 1, -1, -1):
        g_ind = "    " * depth
        lines.append(f"{'    ' * (depth + 1)}1..1")
        n = _count if depth == 0 else 1
        lines.append(f"{g_ind}{'ok' if ok else 'not ok'} {n} - {groups[depth]}")
        lines.append(f"{g_ind}  ---")
        lines.append(f"{g_ind}  location: {_yaml_string(f'{file}:1:1')}")
        lines.append(f"{g_ind}  ...")
    if not groups:
        lines[0] = lines[0].replace(" 1 - ", f" {_count} - ", 1)
    _emit(lines)


_ran = set()


def pytest_sessionfinish(session, exitstatus):
    if _listing(session.config):
        return
    # stopped before its tests ran (errors during collection, its own or the gate's, as pytest stops):
    # each one it collected did not run
    n = getattr(session, "proctor_gate", 0) or session.testsfailed
    if exitstatus == pytest.ExitCode.INTERRUPTED and n and not session.config.option.continue_on_collection_errors:
        why = f"the test did not run: {n} error{'s' if n != 1 else ''} during collection"
        for item in getattr(session, "items", []):
            if item.nodeid not in _ran:
                _point(item.nodeid, item.location[1], "skipped", 0.0, why, None)
    _emit([f"1..{_count}"])
    if _cov is not None or _mon is not None:
        _write_coverage(os.environ["PROCTOR_COVERAGE"])
