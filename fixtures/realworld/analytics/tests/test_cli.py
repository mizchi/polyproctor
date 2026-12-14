"""``python -m bookshop_analytics`` as the nightly job and the api's CI run it."""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

SRC = Path(__file__).resolve().parents[1] / "src"


def run(*args: str, hash_seed: str = "0") -> subprocess.CompletedProcess[str]:
    env = {**os.environ, "PYTHONPATH": str(SRC), "PYTHONHASHSEED": hash_seed}
    return subprocess.run(
        [sys.executable, "-m", "bookshop_analytics", *map(str, args)],
        capture_output=True,
        text=True,
        env=env,
        timeout=60,
        check=False,
    )


def test_report_writes_identical_files_whatever_the_hash_seed(contracts_dir, tmp_path):
    sample = contracts_dir / "orders.sample.jsonl"
    first = run("report", "--orders", sample, "--out", tmp_path / "a", "--currency", "EUR", hash_seed="1")
    second = run("report", "--orders", sample, "--out", tmp_path / "b", "--currency", "EUR", hash_seed="2")
    assert (first.returncode, first.stderr) == (0, "")
    assert first.stdout == f"wrote 12 files to {tmp_path / 'a'} (483 orders counted, EUR)\n"
    files = sorted(p.name for p in (tmp_path / "a").iterdir())
    assert len(files) == 12
    assert second.returncode == 0
    assert [(tmp_path / "a" / f).read_bytes() for f in files] == [(tmp_path / "b" / f).read_bytes() for f in files]
    assert "| net revenue | 38,175.36 EUR |" in (tmp_path / "a" / "summary.md").read_text(encoding="utf-8")


@pytest.mark.parametrize("broken", [False, True], ids=["valid", "broken"])
def test_validate_exit_status(contracts_dir, tmp_path, broken):
    lines = (contracts_dir / "orders.sample.jsonl").read_text(encoding="utf-8").splitlines()[:50]
    if broken:
        order = json.loads(lines[9])
        order["items"][0]["qty"] = 0
        lines[9] = json.dumps(order)
    export = tmp_path / "orders.jsonl"
    export.write_text("\n".join(lines) + "\n", encoding="utf-8")
    result = run("validate", export)
    if broken:
        assert result.returncode == 1
        assert result.stdout == "49 valid order(s), 1 rejected line(s)\n"
        assert result.stderr == f"{export}: line 10 (ord_000010): $.items[0].qty: 0 is less than the minimum 1\n"
    else:
        assert (result.returncode, result.stdout, result.stderr) == (0, "50 valid order(s), 0 rejected line(s)\n", "")


def test_unreadable_export_is_a_usage_error(tmp_path):
    result = run("report", "--orders", tmp_path / "missing.jsonl", "--out", tmp_path / "out")
    assert result.returncode == 2
    assert "cannot read" in result.stderr and "No such file or directory" in result.stderr
    assert not (tmp_path / "out").exists()
