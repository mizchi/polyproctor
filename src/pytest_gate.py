"""pytest plugin for proctor's gate (src/executor.ts, Adapter.gate): a suite's batches stop as one pytest does.

pytest collects all its tests before it runs one, and a file that does not collect (a syntax error,
an import that fails) stops the session before any test runs, unless its configuration says
--continue-on-collection-errors. A suite in several batches is several pytest sessions, and a batch
collects only its own files. So the executor first collects all of them (the gate):

    PROCTOR_GATE_WRITE=<dir> python3 -m pytest --collect-only -q -p pytest_gate <files>

which writes <dir>/collected.json ({"errors": N}) once it has collected them. A batch with
PROCTOR_GATE=<dir> waits for it before it runs a test (or for <dir>/exit: the gate ended without it,
and the batch runs as it would alone); when the gate had errors, it stops as pytest does
(Interrupted: N errors during collection), session.proctor_gate saying N (src/pytest_proctor.py
writes each test it collected as one that did not run).
"""

import json
import os
import time

import pytest


def pytest_collection_finish(session):
    out = os.environ.get("PROCTOR_GATE_WRITE")
    if not out:
        return
    tmp = os.path.join(out, f"collected.json.{os.getpid()}")
    with open(tmp, "w") as f:
        json.dump({"errors": session.testsfailed}, f)
    os.replace(tmp, os.path.join(out, "collected.json"))


@pytest.hookimpl(tryfirst=True)
def pytest_runtestloop(session):
    gate = os.environ.get("PROCTOR_GATE")
    # (errors of its own stop it anyway; with --continue-on-collection-errors none does)
    if not gate or session.config.option.collectonly or session.config.option.continue_on_collection_errors or session.testsfailed:
        return None
    f = os.path.join(gate, "collected.json")
    while not os.path.exists(f):
        if os.path.exists(os.path.join(gate, "exit")):
            return None
        time.sleep(0.005)
    try:
        with open(f) as r:
            n = int(json.load(r).get("errors", 0))
    except (OSError, ValueError):
        return None
    if n:
        session.proctor_gate = n
        raise session.Interrupted(f"{n} error{'s' if n != 1 else ''} during collection")
    return None
