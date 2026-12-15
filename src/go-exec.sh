#!/bin/sh
# go test -exec for the go adapter (src/adapters.ts): runs the test binary, through GOFLAGS' -exec
# if it has one (PROCTOR_GO_EXEC), and when the binary fails says its exit status as go test says
# it without -json ("exit status N"), which go test -json does not say.
# shellcheck disable=SC2086 # PROCTOR_GO_EXEC is a program, as GOFLAGS gives it (no spaces)
$PROCTOR_GO_EXEC "$@"
s=$?
[ "$s" -eq 0 ] || echo "exit status $s"
exit "$s"
