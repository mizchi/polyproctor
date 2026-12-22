import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeByLine, commentSpans } from '../src/comments.ts';

const code = (file: string, text: string) => codeByLine(file, text);

test('comments: JS/TS by the parser, a // in a string or a regex is none', () => {
  const js = ['function g(url) {', '  if (/^https?:\\/\\//.test(url)) return 1; // a URL', "  const s = 'http://x'; /* c */ f();", '  return `a // b', '${s /* in */}`; // done', '}'].join('\n');
  assert.deepEqual(code('a.js', js), ['function g(url) {', '  if (/^https?:\\/\\//.test(url)) return 1;', "  const s = 'http://x'; f();", '  return `a // b', '${s }`;', '}']);
  // ones a tool reads: code (the environment comment in two pieces: Vitest reads it in any text of
  // a test file, a string too, and runs the file in jsdom, as mutation/ runs these tests in Vitest)
  const kept = ['#!/usr/bin/env node', '/** @vitest' + '-environment jsdom */', '/// <reference types="node" />', 'export const a = /*#__PURE__*/ g(); //# sourceMappingURL=a.js.map'].join('\n');
  assert.deepEqual(code('a.ts', kept), kept.split('\n'));
  // a /// of words is a doc comment, as in Rust (§88): no tool reads it
  assert.deepEqual(code('a.ts', '/// The bulk threshold.\n///<amd-module name="a"/>\nexport const BULK = 5;'), ['', '///<amd-module name="a"/>', 'export const BULK = 5;']);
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
  assert.deepEqual(code('a.sh', sh), ['#!/bin/sh', 'echo a#b ${#x} $# \\# "c # no" \'d # no\'', 'cat <<EOF', 'g # no', 'EOF', 'x=1;', '# shellcheck disable=SC2086']);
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

test('comments: Java, Kotlin, Scala, Swift, C#, R and Ruby, their strings and what is no comment there', () => {
  // Java: a text block, a char, an escaped quote; jbang's //DEPS kept; a \u escape of a line break: not known
  assert.deepEqual(code('A.java', 'String a = """\n  // no\n  """; // c\nchar q = \'"\'; /* d */ String s = "// no \\" /* no"; // e\n//DEPS a:b:1'), ['String a = """', '  // no', '  """;', 'char q = \'"\'; String s = "// no \\" /* no";', '//DEPS a:b:1']);
  assert.equal(code('A.java', 'int x = 1; // \\u000a x = 2;'), undefined);
  // Kotlin: a template's own strings, a raw string (no escapes), nested block comments
  assert.deepEqual(code('a.kt', 'val a = "${"/*"} // no" // c\nval r = """\\ // no\n""" /* d /* e */ */\nval c = \'"\' // f'), ['val a = "${"/*"} // no"', 'val r = """\\ // no', '"""', "val c = '\"'"]);
  // Scala: an interpolator's ${...} and $$, a symbol, a raw string's trailing quote; scala-cli's //> using kept
  assert.deepEqual(code('a.scala', 'val a = s"${x + "}"} $$ // no" // c\nval b = \'sym // d\nval r = """a\\""" // e\n//> using scala 3'), ['val a = s"${x + "}"} $$ // no"', "val b = 'sym", 'val r = """a\\"""', '//> using scala 3']);
  // Swift: raw strings by their # count, \(...) with its own strings, a multi-line string
  assert.deepEqual(code('a.swift', 'let a = #"a "b" // no"# // c\nlet t = ##"x "# // no"## // d\nlet b = "\\(f("x // no")) // no" // e\nlet m = """\n// no\n"""'), ['let a = #"a "b" // no"#', 'let t = ##"x "# // no"##', 'let b = "\\(f("x // no")) // no"', 'let m = """', '// no', '"""']);
  // \(...) with brackets and braces of its own inside it (§96: only its parens were tested)
  assert.deepEqual(code('b.swift', 'let c = "\\(a[i]) // no" // f\nlet d = "\\(g { [1][0] }) // no" // g\nlet e = "\\(h(["(": 1])) // no" // h'), ['let c = "\\(a[i]) // no"', 'let d = "\\(g { [1][0] }) // no"', 'let e = "\\(h(["(": 1])) // no"']);
  // C#: verbatim ("" a quote), interpolated ({{ a brace), both, raw
  assert.deepEqual(code('a.cs', 'var a = @"a "" // no"; // c\nvar b = $"{x} // no {{"; // d\nvar i = $@"{y}"" // no"; // e\nvar r = """raw "" // no"""; // f'), ['var a = @"a "" // no";', 'var b = $"{x} // no {{";', 'var i = $@"{y}"" // no";', 'var r = """raw "" // no""";']);
  // a raw interpolated string's holes are code: a string in one may hold the quotes that close it; $$ holes open with {{ ({ is text)
  assert.deepEqual(code('a.cs', 'var h = $"""a {f(""" // no """)} b // no"""; // c\nvar d = $$"""{ "x" {{g("}")}} // no """; /* d */\nvar m = $"""\n  {x}\n  // no\n  """;'), ['var h = $"""a {f(""" // no """)} b // no""";', 'var d = $$"""{ "x" {{g("}")}} // no """;', 'var m = $"""', '  {x}', '  // no', '  """;']);
  // R: a raw string, a string over lines, a `name`; roxygen's @export kept, its prose not
  assert.deepEqual(code('a.R', "x <- r\"(# no)\" # c\n#' @export\n#' doc\ny <- 'a # no\nb' # d\n`a # no` <- 1"), ['x <- r"(# no)"', "#' @export", '', "y <- 'a # no", "b'", '`a # no` <- 1']);
  // Ruby: #{...}, %w(), a here-document, =begin, ?#, a division, a regex, a remainder; magic comments kept
  const rb = ['# frozen_string_literal: true', 'a = %w(# no) # c', 'b = <<~EOS', '  # no', '  EOS', '=begin', 'x = 1', '=end', 'c = ?# # d', 'd = a / b # e', 'puts "ok" if line =~ /^#/ # f', 'e = x % 3 # g', 'f = %q[a [b] # no] # h', 'g = "#{h["# no"]}" # i', 'v = y ? 1 : 2 # j', 'w = :"s # no" # k'].join('\n');
  assert.deepEqual(code('a.rb', rb), ['# frozen_string_literal: true', 'a = %w(# no)', 'b = <<~EOS', '  # no', '  EOS', '', '', '', 'c = ?#', 'd = a / b', 'puts "ok" if line =~ /^#/', 'e = x % 3', 'f = %q[a [b] # no]', 'g = "#{h["# no"]}"', 'v = y ? 1 : 2', 'w = :"s # no"']);
  // a name, a blank and /x or %(..#..): a method's literal argument or a division, as the name is; not known
  assert.equal(code('a.rb', 'x = foo /bar/ # c'), undefined);
  assert.equal(code('a.rb', 'foo %(a # b) # c'), undefined);
  assert.deepEqual(code('Rakefile', 'task :a do # c\n  sh "x # no"\nend'), ['task :a do', '  sh "x # no"', 'end']);
  // a comment after a here-document's << on its line (Ruby's, shell's) is one; a string there over lines: not known
  assert.deepEqual(code('a.rb', 'x = <<-A + <<B # c\n  a # no\n  A\nb # no\nB\ny = foo(<<~X, "# no") # d\n  x\nX'), ['x = <<-A + <<B', '  a # no', '  A', 'b # no', 'B', 'y = foo(<<~X, "# no")', '  x', 'X']);
  assert.deepEqual(code('a.sh', 'cat <<A <<B # c\n# no\nA\n# no\nB\ncat <<E | grep "#x" a#b # d\n# no\nE'), ['cat <<A <<B', '# no', 'A', '# no', 'B', 'cat <<E | grep "#x" a#b', '# no', 'E']);
  assert.equal(code('a.sh', 'cat <<A "x\ny"\nA'), undefined);
});
