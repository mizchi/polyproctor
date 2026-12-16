#!/bin/sh
# rustdoc for src/cargo-each.mjs's doc tests (RUSTDOC): rustdoc itself ($PROCTOR_RUSTDOC), but a
# doc test run (--test) of a crate that PROCTOR_RUSTDOC_SKIP names (a line each) runs nothing, so
# that cargo test --doc builds every package cargo test builds (their features as its) and runs the
# doc tests of some of them. Of a crate PROCTOR_RUSTDOC_ONLY_IN names, only the doc tests that
# PROCTOR_RUSTDOC_ONLY names (a line each, rustdoc's names) run: rustdoc splits the test arguments
# cargo gives at spaces, and a name has spaces, so the others are skipped (--skip) each by a part
# of its name (no spaces) that none of those has, as the crate's doc tests list (its --list; when
# that lists nothing, the names' parts are the filters).
n=
c=
t=
for a do
  [ -n "$n" ] && c=$a
  n=
  case $a in
  --crate-name) n=1 ;;
  --crate-name=*) c=${a#--crate-name=} ;;
  --test) t=1 ;;
  esac
done
had() {
  case "
$2
" in
  *"
$1
"*) return 0 ;;
  esac
  return 1
}
if [ -n "$t" ] && [ -n "$c" ]; then
  had "$c" "$PROCTOR_RUSTDOC_SKIP" && exit 0
  if [ -n "$PROCTOR_RUSTDOC_ONLY" ] && had "$c" "$PROCTOR_RUSTDOC_ONLY_IN"; then
    listed=$("${PROCTOR_RUSTDOC:-rustdoc}" "$@" --test-args --list 2> /dev/null) || listed=
    parts=$(printf '%s\n' "$listed" | awk '
      BEGIN { n = split(ENVIRON["PROCTOR_RUSTDOC_ONLY"], sel, "\n"); for (i = 1; i <= n; i++) mine[sel[i]] = 1 }
      /: test$/ {
        name = substr($0, 1, length($0) - 6)
        some = 1
        if (name in mine) next
        for (j = 1; j <= k; j++) if (index(name, got[j])) next
        best = ""
        m = split(name, w, /[ \t]+/)
        for (j = 1; j <= m; j++) {
          if (w[j] == "" || length(w[j]) <= length(best)) continue
          ok = 1
          for (i = 1; i <= n; i++) if (index(sel[i], w[j])) { ok = 0; break }
          if (ok) best = w[j]
        }
        if (best != "") got[++k] = best
      }
      END {
        if (some) { for (j = 1; j <= k; j++) print "--skip\n" got[j] }
        else for (i = 1; i <= n; i++) { m = split(sel[i], w, /[ \t]+/); for (j = 1; j <= m; j++) if (w[j] != "") print w[j] }
      }')
    set -f
    was=$IFS
    IFS='
'
    for p in $parts; do
      set -- "$@" --test-args "$p"
    done
    IFS=$was
    set +f
  fi
fi
exec "${PROCTOR_RUSTDOC:-rustdoc}" "$@"
