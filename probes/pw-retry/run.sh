#!/bin/bash
# What a retry costs in Playwright: its own retry (the runner process stays, the worker restarts)
# against a second runner process with only the failed test (how proctor retries). 4 tests, 2 workers,
# one test fails once (PROCTOR_FAIL_ONCE), the rest pass. A warm-up, then 5 reps of each, in ms.
#
#   probes/pw-retry/run.sh        (PROCTOR_CHROMIUM: the browser; default /opt/pw-browsers/chromium-*)
cd "$(dirname "$0")/../.."
export PROCTOR_CHROMIUM=${PROCTOR_CHROMIUM:-$(ls -d /opt/pw-browsers/chromium-*/chrome-linux64/chrome | head -1)}
PW=node_modules/.bin/playwright
C=probes/pw-retry/playwright.config.mjs
M=$(mktemp -u)
ms() { echo $(( ($(date +%s%N) - $1) / 1000000 )); }
touch "$M"; PROCTOR_FAIL_ONCE=$M $PW test -c $C --retries=0 >/dev/null 2>&1
for rep in 1 2 3 4 5; do
  touch "$M"; t=$(date +%s%N); PROCTOR_FAIL_ONCE=$M $PW test -c $C --retries=0 >/dev/null 2>&1; echo "all pass: $(ms "$t")"
  rm -f "$M"; t=$(date +%s%N); PROCTOR_FAIL_ONCE=$M $PW test -c $C --retries=1 >/dev/null 2>&1; echo "Playwright's retry (exit $?): $(ms "$t")"
  rm -f "$M"; t=$(date +%s%N); PROCTOR_FAIL_ONCE=$M $PW test -c $C --retries=0 >/dev/null 2>&1; a=$?; t2=$(date +%s%N)
  PROCTOR_FAIL_ONCE=$M $PW test -c $C --retries=0 --grep 'fails once' >/dev/null 2>&1; echo "a second process (exits $a, $?): $(ms "$t"), of which the retry $(ms "$t2")"
done
rm -f "$M"
