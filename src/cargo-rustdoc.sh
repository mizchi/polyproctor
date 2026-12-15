#!/bin/sh
# rustdoc for src/cargo-each.mjs's doc tests (RUSTDOC): rustdoc itself ($PROCTOR_RUSTDOC), but a
# doc test run (--test) of a crate that PROCTOR_RUSTDOC_SKIP names (a line each) runs nothing, so
# that cargo test --doc builds every package cargo test builds (their features as its) and runs the
# doc tests of some of them.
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
if [ -n "$t" ] && [ -n "$c" ]; then
  case "
$PROCTOR_RUSTDOC_SKIP
" in
  *"
$c
"*) exit 0 ;;
  esac
fi
exec "${PROCTOR_RUSTDOC:-rustdoc}" "$@"
