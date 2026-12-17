import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeByLine, commentSpans } from '../src/comments.ts';

const code = (file: string, text: string) => codeByLine(file, text);

test('comments: JS/TS by the parser, a // in a string or a regex is none', () => {
  const js = ['function g(url) {', '  if (/^https?:\\/\\//.test(url)) return 1; // a URL', "  const s = 'http://x'; /* c */ f();", '  return `a // b', '${s /* in */}`; // done', '}'].join('\n');
  assert.deepEqual(code('a.js', js), ['function g(url) {', '  if (/^https?:\\/\\//.test(url)) return 1;', "  const s = 'http://x'; f();", '  return `a // b', '${s }`;', '}']);
  // ones a tool reads: code
  const kept = ['#!/usr/bin/env node', '/** @vitest-environment jsdom */', '/// <reference types="node" />', 'export const a = /*#__PURE__*/ g(); //# sourceMappingURL=a.js.map'].join('\n');
  assert.deepEqual(code('a.ts', kept), kept.split('\n'));
  // a comment and the blanks around it are one blank; its line breaks stay
  assert.deepEqual(code('a.js', 'f(a /* x */ ,b); x = a/**/+b;'), ['f(a ,b); x = a +b;']);
  assert.deepEqual(code('a.ts', 'const a = 1; /* x\ny */ const b = 2;'), ['const a = 1;', 'const b = 2;']);
  assert.equal(commentSpans('a.js', 'const = ;'), undefined);
  assert.equal(commentSpans('a.php', '<?php // x'), undefined);
});

test('comments: Python, its strings, f-strings and directives', () => {
  const py = ['#!/usr/bin/env python', '# -*- coding: utf-8 -*-', "x = f\"{d['#']}\" # c", "y = '''a # b", "# c''' # d", 's = f"{x:#x}"  # e', '# f'].join('\n');
  assert.deepEqual(code('a.py', py), ['#!/usr/bin/env python', '# -*- coding: utf-8 -*-', "x = f\"{d['#']}\"", "y = '''a # b", "# c'''", 's = f"{x:#x}"', '']);
  assert.equal(code('a.py', "x = 'open\ny = 1"), undefined);
});

test('comments: Go, Rust, MoonBit, OCaml', () => {
  const go = ['package a', '//go:embed x', 'var q = `', 'SELECT // no', '` // yes', "var r = '/' // c", '/* b */ var z = "//"'].join('\n');
  assert.deepEqual(code('a.go', go), ['package a', '//go:embed x', 'var q = `', 'SELECT // no', '`', "var r = '/'", ' var z = "//"']);
  // an example compares its // Output: (code); cgo's preamble is C
  assert.deepEqual(code('a_test.go', 'package a\n\n// F prints 1.\nfunc ExampleF() {\n\tfmt.Println(1) // one\n\t// Output: 1\n}\n\n// a helper\nfunc g() {}'), ['package a', '', '', 'func ExampleF() {', '\tfmt.Println(1) // one', '\t// Output: 1', '}', '', '', 'func g() {}']);
  assert.equal(code('a.go', 'package a\n\n// #include <stdio.h>\nimport "C"'), undefined);
  const rs = ['/// doc', "fn f<'a>(x: &'a str) -> char { let s = r#\"// \"no\" \"#; '/' } // c", "/* a /* nested */ b */ let c = '\\'';", "let e = '😀'; // x"].join('\n');
  // doc comments are comments: ppr runs no doc tests
  assert.deepEqual(code('a.rs', rs), ['', "fn f<'a>(x: &'a str) -> char { let s = r#\"// \"no\" \"#; '/' }", " let c = '\\'';", "let e = '😀';"]);
  const mbt = ['let s = "\\{f("//")}" // c', 'let m =', '  #| raw // not', '  $| \\{x} // not', '/// doc', "let c = '/' // y"].join('\n');
  assert.deepEqual(code('a.mbt', mbt), ['let s = "\\{f("//")}"', 'let m =', '  #| raw // not', '  $| \\{x} // not', '', "let c = '/'"]);
  const ml = ['let x\' = 1 (* a "*)" b *) let c = \'"\' (* d *)', 'let s = {|(* no *)|} (** doc *)'].join('\n');
  assert.deepEqual(code('a.ml', ml), ["let x' = 1 let c = '\"'", 'let s = {|(* no *)|}']);
});

test('comments: CSS, HTML, YAML, TOML and shell, their strings and what is no comment there', () => {
  // CSS: a // is none (SCSS and Less: one); a url's, a string's /* none; a /*! licence kept
  const css = ['/*! licence */', 'a { b: url(http://x/*y*/z); } /* c */', 'q::after { content: "/* no */"; } // no'].join('\n');
  assert.deepEqual(code('a.css', css), ['/*! licence */', 'a { b: url(http://x/*y*/z); }', 'q::after { content: "/* no */"; } // no']);
  assert.deepEqual(code('a.scss', 'a { b: url(//cdn/x); } // c\n$x: "//"; /* d */'), ['a { b: url(//cdn/x); }', '$x: "//";']);
  // HTML: an attribute's, a script's and a style's text are no comment; a conditional comment is kept
  const html = ['<a title="<!-- no -->">x</a> <!-- c -->', '<script>const s = "<!-- no -->"; // no</script>', '<!--[if IE]><p>old</p><![endif]-->', '<style>/* no */ p { }</style><!-- d', 'e --> <p>'].join('\n');
  assert.deepEqual(code('a.html', html), ['<a title="<!-- no -->">x</a>', '<script>const s = "<!-- no -->"; // no</script>', '<!--[if IE]><p>old</p><![endif]-->', '<style>/* no */ p { }</style>', '<p>']);
  assert.deepEqual(code('a.xml', '<a><![CDATA[ <!-- no --> ]]></a><!-- c -->'), ['<a><![CDATA[ <!-- no --> ]]></a>']);
  // a quote in a value without quotes is the value's; in a DOCTYPE, quotes anywhere
  assert.deepEqual(code('a.html', "<a title=it's href='x'>t</a> <!-- c -->\n<!DOCTYPE html PUBLIC \"<!-- no -->\"><p>it's</p><!-- d -->"), ["<a title=it's href='x'>t</a>", '<!DOCTYPE html PUBLIC "<!-- no -->"><p>it\'s</p>']);
  // YAML: a # after a space or at a line's start, out of a quoted scalar and a block scalar
  const yaml = [
    'url: http://x#frag # c',
    "a: 'it''s # no' # d",
    'b: "x # no" # e',
    "- it's # f",
    'run: |  # g',
    '  echo a # no',
    '',
    '  echo b # no',
    'k: v',
    'folded: >-',
    '    # no',
    '# h',
    'say: say "hi # x" # i',
  ].join('\n');
  assert.deepEqual(code('a.yml', yaml), ['url: http://x#frag', "a: 'it''s # no'", 'b: "x # no"', "- it's", 'run: |', '  echo a # no', '', '  echo b # no', 'k: v', 'folded: >-', '    # no', '', 'say: say "hi']);
  assert.deepEqual(code('a.yaml', '# yaml-language-server: $schema=x.json\na: 1'), ['# yaml-language-server: $schema=x.json', 'a: 1']);
  // TOML: # anywhere out of a string
  const toml = ['a = "#no" # c', "b = '''", '# no', "''' #d", 'c = 1#e'].join('\n');
  assert.deepEqual(code('a.toml', toml), ['a = "#no"', "b = '''", '# no', "'''", 'c = 1']);
  // shell: a # where a word starts, out of quotes and a here-document
  const sh = ['#!/bin/sh', 'echo a#b ${#x} $# \\# "c # no" \'d # no\' # e', 'cat <<EOF # f', 'g # no', 'EOF', 'x=1;# h', '# shellcheck disable=SC2086'].join('\n');
  assert.deepEqual(code('a.sh', sh), ['#!/bin/sh', 'echo a#b ${#x} $# \\# "c # no" \'d # no\'', 'cat <<EOF # f', 'g # no', 'EOF', 'x=1;', '# shellcheck disable=SC2086']);
  assert.equal(code('a.sh', 'cat <<EOF\nno end'), undefined);
  // a "..." string's $(...) and ${...} have quotes of their own
  assert.deepEqual(code('a.sh', 'echo "$(echo "a # no")" # c\nx="${y:-"b # no"}" # d\necho "${x#y}"'), ['echo "$(echo "a # no")"', 'x="${y:-"b # no"}"', 'echo "${x#y}"']);
  // a comment in a "$(...)" is one; a case's ) in it does not close it
  assert.deepEqual(code('a.sh', 'x="$(echo a # c\n)" # d\ny="$(case $v in a) echo "# no";; (b) :;; esac)" # e\nz="$(echo case)" # f'), ['x="$(echo a', ')"', 'y="$(case $v in a) echo "# no";; (b) :;; esac)"', 'z="$(echo case)"']);
  // and a `...` in a "..." string, its quotes too
  assert.deepEqual(code('a.sh', 'x="`echo "a # no"`" # c'), ['x="`echo "a # no"`"']);
});

test('comments: SQL, C, make, Dockerfile, INI and .env, and a language by its own scan', () => {
  // SQL: a -- before a blank (x--2 is code), out of quotes and names; directives kept
  const sql = ["SELECT 'a -- no', \"b -- no\" -- c", 'FROM t /* d */ WHERE x = 1--2', '---- e', "/*! hint */ SELECT [a -- no] FROM `x -- no`;", '-- name: GetA :one', "SELECT E'it\\'s -- no';"].join('\n');
  assert.deepEqual(code('a.sql', sql), ["SELECT 'a -- no', \"b -- no\"", 'FROM t WHERE x = 1--2', '', '/*! hint */ SELECT [a -- no] FROM `x -- no`;', '-- name: GetA :one', "SELECT E'it\\'s -- no';"]);
  // a quote PostgreSQL closes and MySQL escapes: not known
  assert.equal(code('a.sql', "SELECT 'C:\\' -- c"), undefined);
  // a plpgsql body's comments are comments; a dollar-quoted string's, or another language's body, are not
  const fn = ['CREATE FUNCTION f() RETURNS int AS $$', 'BEGIN', '  -- c', '  RETURN 1; /* d */', 'END;', '$$ LANGUAGE plpgsql;', "SELECT $$it's -- no$$;", 'DO $x$ BEGIN -- e', ' PERFORM 1; END $x$;', 'CREATE FUNCTION g() RETURNS int AS $$', 'return 1 -- no', '$$ LANGUAGE plpython3u;'].join('\n');
  assert.deepEqual(code('a.sql', fn), ['CREATE FUNCTION f() RETURNS int AS $$', 'BEGIN', '', '  RETURN 1;', 'END;', '$$ LANGUAGE plpgsql;', "SELECT $$it's -- no$$;", 'DO $x$ BEGIN', ' PERFORM 1; END $x$;', 'CREATE FUNCTION g() RETURNS int AS $$', 'return 1 -- no', '$$ LANGUAGE plpython3u;']);
  // C: a // a backslash continues; a digit separator, a char, a raw string; GCC's fallthrough kept
  const c = ["int a = 1'000; // c \\", ' still c', "char q = '\"'; /* d */ const char *s = \"// no\"; // e", 'auto r = R"x(a // no', ')" )x"; // f', '/* fallthrough */'].join('\n');
  assert.deepEqual(code('a.c', c), ["int a = 1'000;", '', "char q = '\"'; const char *s = \"// no\";", 'auto r = R"x(a // no', ')" )x";', '/* fallthrough */']);
  // make: a # out of a recipe, a define, a $(...), $#, \#; a comment after a blank in an assignment kept (the blank is the value's)
  const mk = ['X = a # kept', 'Y := $(info # no) $# x', '# d \\', '  still d', 'all: x # e', '\techo # no \\', '\t  # no', '\\# no \\\\# f', 'define T', '# no', 'endef # g'].join('\n');
  assert.deepEqual(code('Makefile', mk), ['X = a # kept', 'Y := $(info # no) $# x', '', '', 'all: x', '\techo # no \\', '\t  # no', '\\# no \\\\', 'define T', '# no', 'endef']);
  assert.equal(code('rules.mk', '.RECIPEPREFIX = >\nall:\n> echo # x'), undefined);
  // Dockerfile: a # at a line's start (in a continued RUN too), out of here-documents (two on a line); directives kept
  const docker = ['# syntax=docker/dockerfile:1', 'FROM a # no', 'RUN echo a \\', '# c', '  b', 'RUN <<A <<B', '# no', 'A', '# no', 'B', '  # d', 'RUN echo "<<x" # no'].join('\n');
  assert.deepEqual(code('Dockerfile.dev', docker), ['# syntax=docker/dockerfile:1', 'FROM a # no', 'RUN echo a \\', '', '  b', 'RUN <<A <<B', '# no', 'A', '# no', 'B', '', 'RUN echo "<<x" # no']);
  // INI: # and ; at a line's start; .env: a # after a blank too, out of a quoted value
  assert.deepEqual(code('setup.cfg', '[a]\n# c\n; d\nk = v # no ; no\n  # e'), ['[a]', '', '', 'k = v # no ; no', '']);
  assert.deepEqual(code('.env.local', "A=1 # c\nB=a#b\nC=\"x # no\" # d\nD='y\n# no' # e\n# f\nE=it's # g"), ['A=1', 'B=a#b', 'C="x # no"', "D='y", "# no'", '', "E=it's"]);
  assert.equal(code('.env', "A='x\\' # x'"), undefined);
  // shell: two here-documents on a line, each body in turn
  assert.deepEqual(code('a.sh', 'cat <<A <<B\n# no\nA\n# no\nB\n# c'), ['cat <<A <<B', '# no', 'A', '# no', 'B', '']);
  // one text, two languages of one comment mark: each by its own scan (a#b is a comment in Python, not in YAML)
  assert.deepEqual(code('a.py', 'a#b'), ['a']);
  assert.deepEqual(code('a.yml', 'a#b'), ['a#b']);
});
