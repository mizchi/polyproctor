"""pytest plugin for proctor's gate (src/executor.ts, Adapter.gate): a suite's batches stop as one pytest does.

pytest collects all its tests before it runs one, and a file that does not collect (a syntax error,
an import that fails) stops the session before any test runs, unless its configuration says
--continue-on-collection-errors. A suite in several batches is several pytest sessions, and a batch
collects only its own files. So each batch (PROCTOR_GATE=<dir>, PROCTOR_GATE_ID=<its name>) says
which of its files did not collect, once it has collected them (<dir>/collected-<id>.json), and
before it runs a test waits until every planned batch (<dir>/plan.json) has said so, or has ended
(<dir>/exit-<id>, the executor's). The files of the batches that had not started when the first did
are collected by the gate (<dir>/gate.json says which batches it stands for):

    PROCTOR_GATE_WRITE=<dir> python3 -m pytest --collect-only -q -p pytest_gate <files>

which writes <dir>/collected.json (<dir>/exit when it ends, without it or with it). When any file
did not collect, the batch stops as pytest does (Interrupted: N errors during collection, N all of
them), session.proctor_gate saying N (src/pytest_proctor.py writes each test it collected as one
that did not run). Without plan.json the gate stands for all the batches: they wait for its
collected.json alone.

Or the batches that start later start with the first, held (PROCTOR_HOLD=<file>): each collects its
own files and says so, as any batch does, and then waits for the file, which the executor writes
when the batch's turn comes, before it runs a test (no gate then: gate.json stands for none). A
batch that stops at the gate does not wait. Nor does one whose executor (PROCTOR_HOLD_PID) is gone:
it stops, as interrupted.

Each wait (the gate's, its turn's) goes to <dir>/waits-<id>.json, when (epoch ms) and with what
CPU: what the executor takes out of the batch's time.
"""

import json
import os
import time

import pytest

_errors = []
_waits = []


def _waited(wait):
    """A wait of the batch (wait() does it), noted for the executor."""
    t, c = time.time(), time.process_time()
    try:
        return wait()
    finally:
        _waits.append({"from": t * 1000, "to": time.time() * 1000, "cpuMs": (time.process_time() - c) * 1000})
        gate, me = os.environ.get("PROCTOR_GATE"), os.environ.get("PROCTOR_GATE_ID")
        if gate and me and os.path.isdir(gate):
            _write(os.path.join(gate, f"waits-{me}.json"), _waits)


def pytest_collectreport(report):
    if report.failed:
        _errors.append(report.nodeid)


def _write(path, data):
    tmp = f"{path}.{os.getpid()}"
    with open(tmp, "w") as f:
        json.dump(data, f)
    os.replace(tmp, path)


def _read(path):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def pytest_collection_finish(session):
    out = os.environ.get("PROCTOR_GATE_WRITE")
    if out:
        _write(os.path.join(out, "collected.json"), {"errors": _errors})
        return
    gate, me = os.environ.get("PROCTOR_GATE"), os.environ.get("PROCTOR_GATE_ID")
    if gate and me and os.path.isdir(gate):
        _write(os.path.join(gate, f"collected-{me}.json"), {"errors": _errors})


def _answer(gate):
    """The files that did not collect, once every planned batch is accounted for; None until then."""
    plan = _read(os.path.join(gate, "plan.json"))
    ended = os.path.exists(os.path.join(gate, "exit"))
    said = _read(os.path.join(gate, "collected.json"))
    if plan is None:
        # the gate stands for all the batches
        if said is not None:
            return set(said.get("errors", []))
        return set() if ended else None
    covers = _read(os.path.join(gate, "gate.json"))
    covers = set(covers.get("covers", [])) if covers else None
    errors = set()
    for b in plan.get("batches", []):
        mine = _read(os.path.join(gate, f"collected-{b}.json"))
        if mine is not None:
            errors |= set(mine.get("errors", []))
        elif os.path.exists(os.path.join(gate, f"exit-{b}")):
            continue
        elif covers is not None and b in covers and (said is not None or ended):
            continue
        else:
            return None
    if said is not None and covers:
        errors |= set(said.get("errors", []))
    return errors


@pytest.hookimpl(tryfirst=True)
def pytest_runtestloop(session):
    gate = os.environ.get("PROCTOR_GATE")
    if session.config.option.collectonly:
        return None
    # (with --continue-on-collection-errors no error stops it)
    if not gate or not os.path.isdir(gate) or session.config.option.continue_on_collection_errors:
        _hold(session)
        return None
    def answered():
        while True:
            errors = _answer(gate)
            if errors is not None:
                return errors
            time.sleep(0.005)

    errors = _waited(answered)
    n = len(errors | set(_errors))
    if n:
        session.proctor_gate = n
        raise session.Interrupted(f"{n} error{'s' if n != 1 else ''} during collection")
    _hold(session)
    return None


def _hold(session):
    """A held batch's wait for its turn (PROCTOR_HOLD), once the gate let it through."""
    go = os.environ.get("PROCTOR_HOLD")
    if not go:
        return
    pid = os.environ.get("PROCTOR_HOLD_PID")

    def turn():
        looked = time.monotonic()
        while not os.path.exists(go):
            time.sleep(0.005)
            if pid and time.monotonic() - looked > 1:
                looked = time.monotonic()
                try:
                    os.kill(int(pid), 0)
                except ProcessLookupError:
                    raise session.Interrupted("the run that held this batch is gone")
                except (OSError, ValueError):
                    pass

    _waited(turn)
