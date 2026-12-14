#!/bin/sh
# Builds the tests with dune and runs them (test/tap.ml: TAP 14 on stdout, a process per test).
#
#   ./run.sh [--test=NAME ...]
#
# With PROCTOR_COVERAGE_DIR: built with bisect_ppx (dune --instrument-with), and each test's process
# writes its counts to a directory of its own there, with the test it belongs to (src/coverage.ts,
# bisect). The tools come from the opam switch "default" when there is opam (PROCTOR_OPAM_SWITCH).
cd "$(dirname "$0")" || exit 2
in_opam=""
if command -v opam >/dev/null 2>&1; then in_opam="opam exec --switch=${PROCTOR_OPAM_SWITCH:-default} --"; fi
export OPAMROOTISOK=1
if [ -z "$PROCTOR_COVERAGE_DIR" ]; then
  $in_opam dune build --display=quiet ./test/test_stock.exe >&2 || exit 2
  exec ./_build/default/test/test_stock.exe --unit=test/test_stock.ml "$@"
fi
$in_opam dune build --display=quiet --instrument-with bisect_ppx ./test/test_stock.exe >&2 || exit 2
# the harness's own process: its counts (what the module loads) are no test's
mkdir -p "$PROCTOR_COVERAGE_DIR/harness"
BISECT_FILE="$PROCTOR_COVERAGE_DIR/harness/bisect" BISECT_SILENT="$PROCTOR_COVERAGE_DIR/bisect.log" exec ./_build/default/test/test_stock.exe --unit=test/test_stock.ml "$@"
