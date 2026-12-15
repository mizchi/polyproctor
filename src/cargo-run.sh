#!/bin/sh
# cargo's target runner for src/cargo-each.mjs. It runs nothing: it records the binary cargo would
# run, its arguments, its directory and its environment in PROCTOR_CARGO_CAPTURE/<binary>.{argv,cwd,env},
# for cargo-each.mjs to run it (or each of its tests alone) once every package is built, there and
# with those. (Without sh, cargo-each.mjs --capture does the same.)
#
# With PROCTOR_CARGO_DOC (coverage per doc test), it is rustdoc's runner of a doc test's binary, which
# cargo gives it: it records the binary (PROCTOR_CARGO_DOC/N, N one after another) and runs it, through
# the project's runner (PROCTOR_CARGO_CHAIN, an argument a line), with a profile of its own.
if [ -n "$PROCTOR_CARGO_DOC" ]; then
  { read -r n < "$PROCTOR_CARGO_DOC/next"; } 2> /dev/null || n=0
  echo $((n + 1)) > "$PROCTOR_CARGO_DOC/next"
  d=$PROCTOR_CARGO_DOC/$n
  { mkdir -p "$d" && cp "$1" "$d/object" && pwd > "$d/cwd"; } || exit 101
  env -0 > "$d/env" 2> /dev/null || : > "$d/env"
  export LLVM_PROFILE_FILE="$d/%m-%p.profraw"
  set -f
  IFS='
'
  # shellcheck disable=SC2086 # an argument a line, no globs
  exec $PROCTOR_CARGO_CHAIN "$@"
fi
f=$PROCTOR_CARGO_CAPTURE/${1##*/}
{ pwd > "$f.cwd" && printf '%s\0' "$@" > "$f.argv"; } || exit 101
env -0 > "$f.env" 2> /dev/null ||
  "$PROCTOR_CARGO_NODE" -e 'for (const [k, v] of Object.entries(process.env)) process.stdout.write(`${k}=${v}\0`)' > "$f.env" ||
  exit 101
