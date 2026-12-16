#!/bin/sh
# cargo's target runner for src/cargo-each.mjs (without sh, cargo-each.mjs --capture does the same),
# one of three ways. Its first argument may be --proctor-chain=FILE: the project's runner for the
# binary's triple, an argument a line, which it runs the binary through. Before anything else it
# gives back what cargo-each.mjs changed to be cargo's runner (PROCTOR_CARGO_RESTORE: NAME=VALUE, or
# NAME to unset, a line each), so that the binaries see the environment as it was.
#
# PROCTOR_CARGO_CAPTURE: it runs nothing: it records the binary cargo would run, its arguments, its
# directory and its environment in PROCTOR_CARGO_CAPTURE/<binary>.{argv,cwd,env}, for cargo-each.mjs
# to run it (or each of its tests alone) once every package is built, there and with those.
#
# PROCTOR_CARGO_EXEC: it runs the binary as cargo hands it over, through the project's runner, one of
# libtest with --test-threads=PROCTOR_CARGO_THREADS (or the one cargo gives, which the others do not
# get: PROCTOR_CARGO_STRIP), and one of libtest with PROCTOR_CARGO_PRELOAD (src/cargo-exit.c), which
# writes which test's thread ends it to PROCTOR_CARGO_EXEC/<binary>.exit.
# When it fails, the runner records it (PROCTOR_CARGO_EXEC/<binary>.*), says so in a line of its own
# (which cargo-each.mjs takes out) and waits for PROCTOR_CARGO_EXEC/<binary>.go: nothing else runs
# while cargo-each.mjs reads what the binary did.
#
# PROCTOR_CARGO_DOC (doc tests with coverage): it is rustdoc's runner of a doc test's binary, which
# cargo gives it (rust_out, when PROCTOR_CARGO_EXEC runs the others): it keeps the binary, its
# directory and its environment in a directory of its own (PROCTOR_CARGO_DOC/<pid>) and runs it,
# through the project's runner, with its profile there (unless PROCTOR_CARGO_DOC_TOP: then where
# LLVM_PROFILE_FILE says).
node=$PROCTOR_CARGO_NODE
chain=
case $1 in
--proctor-chain=*)
  chain=$(cat "${1#--proctor-chain=}") || exit 101
  shift
  ;;
esac
if [ -n "$PROCTOR_CARGO_RESTORE" ]; then
  while IFS= read -r kv; do
    case $kv in
    *=*) export "${kv%%=*}=${kv#*=}" ;;
    ?*) unset "$kv" ;;
    esac
  done << EOF
$PROCTOR_CARGO_RESTORE
EOF
fi
envs() {
  env -0 2> /dev/null ||
    "$node" -e 'for (const [k, v] of Object.entries(process.env)) process.stdout.write(`${k}=${v}\0`)'
}
record() {
  f=$1
  shift
  { pwd > "$f.cwd" && printf '%s\0' "$@" > "$f.argv" && envs > "$f.env"; } || return 1
}
# the crate's root of binary $1 (its first source in rustc's dep-info beside it, from the
# workspace's directory $2 where it is not absolute), real
root() {
  r=$(awk 'NR == 1 {
      for (i = 1; i < length($0); i++) if (substr($0, i, 2) == ": " && substr($0, i - 1, 1) != "\\") break
      p = ""
      for (i += 2; i <= length($0); i++) {
        ch = substr($0, i, 1)
        if (ch == "\\" && substr($0, i + 1, 1) == " ") { p = p " "; i++ }
        else if (ch == " ") break
        else p = p ch
      }
      print p
      exit
    }' "$1.d" 2> /dev/null) || return 1
  [ -n "$r" ] || return 1
  case $r in /*) ;; *) r=$2/$r ;; esac
  (cd "${r%/*}" 2> /dev/null && printf '%s/%s\n' "$(pwd -P)" "${r##*/}")
}
if [ -n "$PROCTOR_CARGO_FAST" ]; then
  # cargo test with nothing of ours but this (src/cargo-each.mjs fast, where src/cargo-exit.c cannot
  # be): a binary PROCTOR_CARGO_FAST_SKIP names, as cargo-exit.c's PROCTOR_CARGO_EXIT_SKIP does, ends
  # at once; the others are recorded as cargo-exit.c records them (PROCTOR_CARGO_FAST/<binary>.*) and
  # run, through the project's runner; rustdoc's (rust_out) run as they come below, kept with
  # coverage (PROCTOR_CARGO_DOC)
  fd=$PROCTOR_CARGO_FAST
  sk=$PROCTOR_CARGO_FAST_SKIP
  ws=$PROCTOR_CARGO_FAST_WS
  unset PROCTOR_CARGO_FAST PROCTOR_CARGO_FAST_SKIP PROCTOR_CARGO_FAST_WS
  b=${1##*/}
  case $b in
  rust_out | rust_out.exe) ;;
  *)
    unset PROCTOR_CARGO_DOC PROCTOR_CARGO_DOC_TOP PROCTOR_CARGO_NODE PROCTOR_CARGO_RESTORE
    c=$(printf '%s\n' "${b%.exe}" | sed 's/-[0-9a-f]\{16\}$//')
    tab=$(printf '\t')
    mine=
    while IFS= read -r e; do
      case $e in
      "$c") exit 0 ;;
      "$c$tab"*)
        [ -n "$mine" ] || mine=$(root "$1" "$ws") || mine=-
        [ "$mine" = "${e#*"$tab"}" ] && exit 0
        ;;
      esac
    done << SKIPS
$sk
SKIPS
    record "$fd/$b" "$@" || exit 101
    set -f
    IFS='
'
    # shellcheck disable=SC2086 # an argument a line, no globs
    exec $chain "$@"
    ;;
  esac
fi
if [ -n "$PROCTOR_CARGO_CAPTURE" ]; then
  record "$PROCTOR_CARGO_CAPTURE/${1##*/}" "$@" || exit 101
  exit 0
fi
set -f
IFS='
'
x=$PROCTOR_CARGO_EXEC
case ${1##*/} in
# rustdoc's doc tests: it says how they ended
rust_out | rust_out.exe) x= ;;
*) [ -z "$x" ] || unset PROCTOR_CARGO_DOC ;;
esac
if [ -n "$PROCTOR_CARGO_DOC" ]; then
  [ -d "$PROCTOR_CARGO_DOC" ] || exit 101
  d=$PROCTOR_CARGO_DOC/$$
  while ! mkdir "$d" 2> /dev/null; do
    [ -e "$d" ] || exit 101
    d=${d}_
  done
  { cp "$1" "$d/object" && pwd > "$d/cwd"; } || exit 101
  [ -n "$PROCTOR_CARGO_DOC_TOP" ] || export LLVM_PROFILE_FILE="$d/%m-%p.profraw"
  unset PROCTOR_CARGO_DOC PROCTOR_CARGO_DOC_TOP PROCTOR_CARGO_NODE PROCTOR_CARGO_EXEC PROCTOR_CARGO_THREADS PROCTOR_CARGO_STRIP PROCTOR_CARGO_PRELOAD PROCTOR_CARGO_RESTORE PROCTOR_CARGO_LIBTEST
  envs > "$d/env" || : > "$d/env"
  # shellcheck disable=SC2086 # an argument a line, no globs
  exec $chain "$@"
fi
t=$PROCTOR_CARGO_THREADS
strip=$PROCTOR_CARGO_STRIP
pre=$PROCTOR_CARGO_PRELOAD
lt=$PROCTOR_CARGO_LIBTEST
unset PROCTOR_CARGO_EXEC PROCTOR_CARGO_THREADS PROCTOR_CARGO_STRIP PROCTOR_CARGO_NODE PROCTOR_CARGO_PRELOAD PROCTOR_CARGO_RESTORE PROCTOR_CARGO_DOC PROCTOR_CARGO_DOC_TOP PROCTOR_CARGO_LIBTEST
# shellcheck disable=SC2086 # an argument a line, no globs
[ -n "$x" ] || exec $chain "$@"
# --test-threads=K, ours: for libtest's binaries (PROCTOR_CARGO_THREADS), not for the others
# (PROCTOR_CARGO_STRIP); all are libtest's where no manifest says harness = false (PROCTOR_CARGO_LIBTEST)
if [ -n "$lt" ] || grep -qa test-threads "$1"; then
  [ -z "$t" ] || set -- "$@" "--test-threads=$t"
else
  pre=
  if [ -n "$strip" ]; then
    exe=$1
    shift
    for a do
      shift
      [ "$a" = "$strip" ] || set -- "$@" "$a"
    done
    set -- "$exe" "$@"
  fi
fi
f=$x/${1##*/}
if [ -n "$pre" ]; then
  # the thread that ends it (src/cargo-exit.c, which waits for the binary through the project's
  # runner), LD_PRELOAD as it was for what it runs
  # shellcheck disable=SC2086
  if [ -n "${LD_PRELOAD+x}" ]; then
    PROCTOR_CARGO_EXIT_LD=$LD_PRELOAD PROCTOR_CARGO_EXIT_FILE=$f.exit PROCTOR_CARGO_EXIT_EXE=$1 LD_PRELOAD="$pre $LD_PRELOAD" $chain "$@"
  else
    PROCTOR_CARGO_EXIT_FILE=$f.exit PROCTOR_CARGO_EXIT_EXE=$1 LD_PRELOAD=$pre $chain "$@"
  fi
else
  # shellcheck disable=SC2086
  $chain "$@"
fi
s=$?
[ "$s" -eq 0 ] && exit 0
record "$f" "$@"
printf '\036proctor-cargo-ended %s %s\n' "$s" "${1##*/}"
while [ ! -e "$f.go" ]; do sleep 0.01 2> /dev/null || sleep 1; done
exit "$s"
