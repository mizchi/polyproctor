#!/bin/sh
# cargo's target runner for src/cargo-each.mjs.
#
# With PROCTOR_CARGO_CAPTURE (cargo-each.mjs --each), it runs nothing: it records the binary cargo
# would run, its arguments, its directory and its environment in PROCTOR_CARGO_CAPTURE/<binary>, for
# cargo-each.mjs to run each of its tests alone, there and with those.
#
# Otherwise a binary of libtest runs as cargo test runs it, with libtest's threads
# (PROCTOR_CARGO_THREADS) and the selected tests (PROCTOR_CARGO_ONLY, a name a line; libtest's
# --exact), without a node of its own to start. Any other binary (harness = false) goes to
# cargo-each.mjs --runner, which runs it as a test.
exe=$1
if [ -n "$PROCTOR_CARGO_CAPTURE" ]; then
  d=$PROCTOR_CARGO_CAPTURE/${exe##*/}
  mkdir -p "$d" && pwd > "$d/cwd" && printf '%s\0' "$@" > "$d/argv" || exit 101
  env -0 > "$d/env" 2> /dev/null ||
    "$PROCTOR_CARGO_NODE" -e 'for (const [k, v] of Object.entries(process.env)) process.stdout.write(`${k}=${v}\0`)' > "$d/env" ||
    exit 101
  exit 0
fi
if grep -qa test-threads "$exe"; then
  shift
  set -- "$@" "--test-threads=$PROCTOR_CARGO_THREADS"
  if [ -n "${PROCTOR_CARGO_ONLY+set}" ]; then
    set -f
    IFS='
'
    # shellcheck disable=SC2086 # a name a line, no globs
    set -- "$@" --exact $PROCTOR_CARGO_ONLY
  fi
  exec "$exe" "$@"
fi
exec "$PROCTOR_CARGO_NODE" "$(dirname "$0")/cargo-each.mjs" --runner "$@"
