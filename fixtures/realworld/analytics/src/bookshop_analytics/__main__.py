"""Command line: ``python -m bookshop_analytics``.

``report --orders FILE --out DIR [--currency USD]``
    Write ``summary.md`` and the CSV tables for an order export. Lines that
    fail validation are left out and listed on stderr and in the summary.

``validate FILE``
    Check an order export against the contract; exit 1 if any line fails.

Exit status 2 means the command line was wrong or the file unreadable.
"""

from __future__ import annotations

import argparse
import sys
from collections.abc import Sequence
from pathlib import Path

from . import __version__
from .money import MINOR_UNIT_DIGITS
from .orders import LoadResult, load_orders
from .report import build_report, write_report


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m bookshop_analytics", description="Bookshop sales analytics.")
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    commands = parser.add_subparsers(dest="command", required=True)

    report = commands.add_parser("report", help="write summary.md and CSV tables for an order export")
    report.add_argument("--orders", type=Path, required=True, help="order export (JSON Lines)")
    report.add_argument("--out", type=Path, required=True, help="directory for the report files")
    report.add_argument(
        "--currency", default="USD", choices=sorted(MINOR_UNIT_DIGITS), help="reporting currency (default: USD)"
    )

    validate = commands.add_parser("validate", help="check an order export against the contract")
    validate.add_argument("orders", type=Path, help="order export (JSON Lines)")
    return parser


def _load(parser: argparse.ArgumentParser, path: Path) -> LoadResult:
    try:
        return load_orders(path)
    except OSError as exc:
        parser.error(f"cannot read {path}: {exc.strerror}")
    except UnicodeDecodeError as exc:
        parser.error(f"cannot read {path}: not UTF-8 ({exc.reason})")


def main(argv: Sequence[str] | None = None) -> int:
    """Run the command line; return the exit status."""
    parser = _parser()
    args = parser.parse_args(argv)
    loaded = _load(parser, args.orders)
    for rejection in loaded.rejections:
        print(f"{args.orders}: {rejection}", file=sys.stderr)

    if args.command == "validate":
        print(f"{len(loaded.orders)} valid order(s), {len(loaded.rejections)} rejected line(s)")
        return 1 if loaded.rejections else 0

    report = build_report(loaded, currency=args.currency)
    written = write_report(report, args.out)
    print(f"wrote {len(written)} files to {args.out} ({len(report.sales)} orders counted, {report.currency})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
