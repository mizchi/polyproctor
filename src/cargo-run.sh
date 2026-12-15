#!/bin/sh
# cargo's target runner for src/cargo-each.mjs (without sh, cargo-each.mjs --capture does the same),
# one of three ways:
#
# PROCTOR_CARGO_CAPTURE: it runs nothing: it records the binary cargo would run, its arguments, its
# directory and its environment in PROCTOR_CARGO_CAPTURE/<binary>.{argv,cwd,env}, for cargo-each.mjs
# to run it (or each of its tests alone) once every package is built, there and with those.
#
# PROCTOR_CARGO_EXEC: it runs the binary as cargo hands it over, through the project's runner
# (PROCTOR_CARGO_CHAIN, an argument a line), one of libtest with --test-threads=PROCTOR_CARGO_THREADS
# (or the one cargo gives, which the others do not get: PROCTOR_CARGO_STRIP).
# When it fails, the runner records it (PROCTOR_CARGO_EXEC/<binary>.*), says so in a line of its own
# (which cargo-each.mjs takes out) and waits for PROCTOR_CARGO_EXEC/<binary>.go: nothing else runs
# while cargo-each.mjs reads what the binary did.
#
# PROCTOR_CARGO_DOC (doc tests with coverage): it is rustdoc's runner of a doc test's binary, which
# cargo gives it: it keeps the binary, its directory and its environment in a directory of its own
# (PROCTOR_CARGO_DOC/<pid>) and runs it, through the project's runner, with its profile there (unless
# PROCTOR_CARGO_DOC_TOP: then where LLVM_PROFILE_FILE says).
node=$PROCTOR_CARGO_NODE
envs() {
  env -0 2> /dev/null ||
    "$node" -e 'for (const [k, v] of Object.entries(process.env)) process.stdout.write(`${k}=${v}\0`)'
}
record() {
  f=$1
  shift
  { pwd > "$f.cwd" && printf '%s\0' "$@" > "$f.argv" && envs > "$f.env"; } || return 1
}
if [ -n "$PROCTOR_CARGO_CAPTURE" ]; then
  record "$PROCTOR_CARGO_CAPTURE/${1##*/}" "$@" || exit 101
  exit 0
fi
chain=$PROCTOR_CARGO_CHAIN
set -f
IFS='
'
if [ -n "$PROCTOR_CARGO_DOC" ]; then
  [ -d "$PROCTOR_CARGO_DOC" ] || exit 101
  d=$PROCTOR_CARGO_DOC/$$
  while ! mkdir "$d" 2> /dev/null; do
    [ -e "$d" ] || exit 101
    d=${d}_
  done
  { cp "$1" "$d/object" && pwd > "$d/cwd"; } || exit 101
  [ -n "$PROCTOR_CARGO_DOC_TOP" ] || export LLVM_PROFILE_FILE="$d/%m-%p.profraw"
  unset PROCTOR_CARGO_DOC PROCTOR_CARGO_DOC_TOP PROCTOR_CARGO_CHAIN PROCTOR_CARGO_NODE
  envs > "$d/env" || : > "$d/env"
  # shellcheck disable=SC2086 # an argument a line, no globs
  exec $chain "$@"
fi
x=$PROCTOR_CARGO_EXEC
t=$PROCTOR_CARGO_THREADS
strip=$PROCTOR_CARGO_STRIP
unset PROCTOR_CARGO_EXEC PROCTOR_CARGO_THREADS PROCTOR_CARGO_STRIP PROCTOR_CARGO_CHAIN PROCTOR_CARGO_NODE
case ${1##*/} in
# rustdoc's doc tests: it says how they ended
rust_out | rust_out.exe) x= ;;
esac
# shellcheck disable=SC2086 # an argument a line, no globs
[ -n "$x" ] || exec $chain "$@"
# --test-threads=K, ours: for libtest's binaries (PROCTOR_CARGO_THREADS), not for the others (PROCTOR_CARGO_STRIP)
if grep -qa test-threads "$1"; then
  [ -z "$t" ] || set -- "$@" "--test-threads=$t"
elif [ -n "$strip" ]; then
  exe=$1
  shift
  for a do
    shift
    [ "$a" = "$strip" ] || set -- "$@" "$a"
  done
  set -- "$exe" "$@"
fi
# shellcheck disable=SC2086
$chain "$@"
s=$?
[ "$s" -eq 0 ] && exit 0
f=$x/${1##*/}
record "$f" "$@"
printf '\036proctor-cargo-ended %s %s\n' "$s" "${1##*/}"
while [ ! -e "$f.go" ]; do sleep 0.01 2> /dev/null || sleep 1; done
exit "$s"
