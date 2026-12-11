"""pytest plugin for pts: TAP 14 on stdout, one test point as soon as each test ends.

    PYTHONPATH=<pts>/src python3 -m pytest -p no:terminal -p pytest_pts tests/

pytest's JUnit XML is written when the session ends, so the orchestrator would learn of a failure
only then; this writes each test when its teardown is done, with what src/results.ts reads from
node:test's TAP: duration_ms, location (file:line:col), error and stack. A test in a class is a
subtest of a group named after the class, so that its names are [Class, test], as in the JUnit
report (xunit1). Setup, call and teardown add up to one point: it fails if one of them failed, and
is skipped if setup or call skipped. The terminal reporter is off (-p no:terminal): its dots would
land in the stream.

With PTS_COVERAGE=<file>: coverage.py per test, as LCOV with a record per test (TN: its node id) in
that file (src/coverage.ts, lcov). Coverage starts when the plugin loads, before conftest.py, and each
test's setup, call and teardown run in a context of its own; what runs on import (no test's) goes to
every test, but the headers of the functions at the top of each file and of the methods of its classes
(their decorators and def line): those run for every test whether it calls the function or not. The statements coverage.py finds in a
file are its DA lines. PTS_COVERAGE_SOURCE: the directory to measure (default the cwd).
"""

import ast
import json
import os
import sys

import pytest

_out = sys.__stdout__
_count = 0
_state = {}


def _yaml_string(s):
    return json.dumps(s)


def _emit(lines):
    _out.write("\n".join(lines) + "\n")
    _out.flush()


_cov = None
_tests = []
if os.environ.get("PTS_COVERAGE"):
    import coverage

    _cov = coverage.Coverage(data_file=None, source=[os.environ.get("PTS_COVERAGE_SOURCE") or os.getcwd()], config_file=False)
    _cov.start()


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_protocol(item, nextitem):
    if _cov is None:
        yield
        return
    _tests.append(item.nodeid)
    _cov.switch_context(item.nodeid)
    try:
        yield
    finally:
        _cov.switch_context("")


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
    _cov.stop()
    data = _cov.get_data()
    per_test = {t: {} for t in _tests}
    statements = {}
    for f in sorted(data.measured_files()):
        try:
            statements[f] = sorted(_cov.analysis2(f)[1])
        except Exception:
            continue
        by_line = data.contexts_by_lineno(f)
        on_import = {l for l, cs in by_line.items() if "" in cs} - _headers(f)
        for t in per_test:
            per_test[t][f] = set(on_import)
        for l, cs in by_line.items():
            for c in cs:
                if c in per_test:
                    per_test[c][f].add(l)
    out = []
    for t, files in per_test.items():
        out.append(f"TN:{t}")
        for f, lines in files.items():
            if not lines:
                continue
            out.append(f"SF:{f}")
            out.extend(f"DA:{l},{1 if l in lines else 0}" for l in statements[f])
            out.append("end_of_record")
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(out) + "\n")


def pytest_sessionstart(session):
    _emit(["TAP version 14"])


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
    path, lineno, _domain = report.location
    parts = report.nodeid.split("::")
    file, names = parts[0], parts[1:]
    location = f"{file}:{(lineno or 0) + 1}:1"
    global _count
    _count += 1
    ok = st["status"] != "failed"
    directive = ""
    if st["status"] == "skipped":
        reason = (st["skip"] or "").replace("Skipped: ", "", 1).replace("#", "\\#").replace("\n", " ")
        directive = f" # SKIP {reason}" if reason else " # SKIP"
    yaml = [f"duration_ms: {round(st['ms'], 3)}", f"location: {_yaml_string(location)}"]
    if st["status"] == "failed":
        text = st["longrepr"] or "failed"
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


def pytest_sessionfinish(session, exitstatus):
    _emit([f"1..{_count}"])
    if _cov is not None:
        _write_coverage(os.environ["PTS_COVERAGE"])
