import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeByLine, commentSpans, commentsOf, lexes, lexOf, TYPE_META, TYPE_PRE } from '../src/comments.ts';

const code = (file: string, text: string) => codeByLine(file, text);

/**
 * a text with its comments and strings marked (§105): ‹a comment›, ⟪one a tool reads⟫, «a string»;
 * undefined where lexOf knows none (a text that does not close, a language not here)
 */
const marked = (file: string, text: string): string | undefined => {
  const l = lexOf(file, text);
  if (!l) return undefined;
  const at: [number, number, string][] = [];
  l.comments.forEach(([a, b], i) => at.push([a, 1, l.kept[i] ? '⟪' : '‹'], [b, 0, l.kept[i] ? '⟫' : '›']));
  for (const [a, b] of l.strings) at.push([a, 1, '«'], [b, 0, '»']);
  // at one offset, a close before an open
  at.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  let out = '';
  let k = 0;
  for (const [p, , m] of at) {
    out += text.slice(k, p) + m;
    k = p;
  }
  return out + text.slice(k);
};

/** a JS/TS text's spans from lexOf as their texts; a type with its flags (TYPE_PRE, TYPE_META) as [text, flags] */
const parts = (file: string, text: string) => {
  const l = lexOf(file, text);
  const t = (xs?: [number, number][]) => xs?.map(([a, b]) => text.slice(a, b));
  return l && { types: l.types?.map(([a, b, f]) => (f ? [text.slice(a, b), f] : text.slice(a, b))), strings: t(l.strings), modules: t(l.modules), constEnums: t(l.constEnums), routines: t(l.routines), statements: t(l.statements) };
};

// first in the file: commentsOf loads the parser itself when no lexOf has (§105)
test('comments: commentsOf, a JS/TS text by its parse alone, another by its scan', () => {
  assert.deepEqual(commentsOf('a.ts', 'let a: A; // c'), [[10, 14]]);
  // the same text as JS does not parse (each language its own memo)
  assert.equal(commentsOf('a.js', 'let a: A; // c'), undefined);
  assert.deepEqual(commentsOf('a.py', 'x = 1 # c'), [[6, 9]]);
});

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
  // commentSpans: those that run nothing; all: the ones a tool reads too
  assert.deepEqual(commentSpans('a.go', '//go:build x\n// c'), [[13, 17]]);
  assert.deepEqual(commentSpans('a.go', '//go:build x\n// c', true), [[0, 12], [13, 17]]);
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

test('comments: Python, Go, Rust, MoonBit and OCaml at the edges of their strings and comments (§105)', () => {
  // (a string's prefix, an f-string's braces, a rune, a char literal or a lifetime, a raw string's hashes, MoonBit's #| and $| lines; undefined: a text that does not close, or that reads two ways)
  const cases: [string, string, string | undefined][] = [
    ['a.py', '#', '‹#›'],
    ['a.py', 'y"', undefined],
    ['a.py', '"\n"', undefined],
    ['a.py', '"\\"', undefined],
    ['a.py', "ef''", "ef«''»"],
    ['a.py', 'f"]"', '«f"]"»'],
    ['a.py', 'f"{[\'\'}]"', undefined],
    ['a.py', '\n\n#coding:x', '\n\n‹#coding:x›'],
    ['a.go', "'c", undefined],
    ['a.go', '"\\"', undefined],
    ['a.go', "'\\'", undefined],
    ['a.go', 'n"C"', 'n«"C"»'],
    ['a.go', '\'\'"\n"', undefined],
    ['a.go', '//*line ', '‹//*line ›'],
    ['a.go', '// +build', '⟪// +build⟫'],
    ['a.go', 'func Example(\n}\nfunc Example(//', 'func Example(\n}\nfunc Example(//'],
    ['a.rs', "'\\", "'\\"],
    ['a.rs', "'c", "'c"],
    ['a.rs', "😀'", "😀'"],
    ['a.rs', '"\n"', '«"\n"»'],
    ['a.rs', "'😀'", "«'😀'»"],
    ['a.rs', "'\\ &", "'\\ &"],
    ['a.rs', "'\\''", "«'\\''»"],
    ['a.rs', 'br""', '«br""»'],
    ['a.rs', "'\\u{'", "«'\\u{'»"],
    ['a.rs', 'r""""', '«r""»«""»'],
    ['.a.mbt', '$', '$'],
    ['aa.mbt', ' |', ' |'],
    ['a.mbt', " /'", " /'"],
    ['a.mbt', "'''", "'''"],
    ['a.mbt', "'/'", "«'/'»"],
    ['a.mbt', '$|\\{', undefined],
    ['a.ml', '"\n"', '«"\n"»'],
    ['a.ml', "'a'", "«'a'»"],
    ['a.ml', '{d|', undefined],
    ['a.ml', '{{|}', undefined],
    ['a.ml', "'\\|\n'", "'\\|\n'"],
    ['a.ml', '(*(*)', undefined],
  ];
  for (const [file, text, want] of cases) assert.equal(marked(file, text), want, `${file}: ${JSON.stringify(text)}`);
});

test('comments: CSS, HTML, YAML, TOML and shell at the edges of their strings and comments (§105)', () => {
  // (a string a newline ends, url(), a tag's values, CDATA, a quoted or block scalar where one starts, $'', a here-document, a case's ) in a $(...); undefined: a text that does not close, or that reads two ways)
  const cases: [string, string, string | undefined][] = [
    ['a.css', 'u', 'u'],
    ['a.css', '"""\n', '«""»«"»\n'],
    ['a.css', 'URL(', undefined],
    ['a.css', '""\'\\\'', undefined],
    ['a.css', 'url()', '«url()»'],
    ['a.css', "url( ')", undefined],
    ['a.scss', 'url(', undefined],
    ['a.scss', 'url(")', undefined],
    ['a.html', '<', '<'],
    ['a.html', ' d', ' d'],
    ['a.html', '<p', undefined],
    ['a.xml', '><c', undefined],
    ['a.html', "<!'>", undefined],
    ['a.htm', '<!--', undefined],
    ['a.html', '<e=">', undefined],
    ['a.html', "<e=t'>", "«<e=t'>»"],
    ['a.html', '<c<style>', '«<c<style>»'],
    ['a.htm', '<!-- ko-->', '⟪<!-- ko-->⟫'],
    ['a.xml', '<![CDATA[>', undefined],
    ['a.xml', '<![CDATA[]]>', '«<![CDATA[]]>»'],
    ['a.html', '<style></style>', '«<style></style>»'],
    ['a.yaml', " '", undefined],
    ['a.yaml', "-'", "-'"],
    ['a.yaml', "['", undefined],
    ['a.yml', '{|', '{|'],
    ['A.YML', '|\n', '«|\n»'],
    ['a.yaml', '| ', '«| »'],
    ['a.yaml', '|>', '|>'],
    ['a.yml', '| #', '«| »‹#›'],
    ['a.yaml', ">& '", ">& '"],
    ['a.yaml', "t & '", undefined],
    ['a.yml', '#cloud-config', '⟪#cloud-config⟫'],
    [
      'a.yaml',
      [
        'a: "x # no',
        'b # no" # c',
        "b: 'it''s' # d",
        "c: &anc 'v # no' # e",
        'd: !tag "w # no" # f',
        'e: [ \'x # no\', "y # no" ] # g',
        "f: { k: 'v' } # h",
        "? 'key # no' # i",
        "- 'item # no' # j",
        'g: |+2 # k',
        '   x # no',
        '',
        '   y # no',
        'h: >1',
        '  z # no',
        "--- 'doc # no' # l",
        "it's: here # m",
        '#cloud-config',
        '',
      ].join('\n'),
      [
        'a: «"x # no',
        'b # no"» ‹# c›',
        "b: «'it''s'» ‹# d›",
        "c: &anc «'v # no'» ‹# e›",
        'd: !tag «"w # no"» ‹# f›',
        'e: [ «\'x # no\'», «"y # no"» ] ‹# g›',
        "f: { k: «'v'» } ‹# h›",
        "? «'key # no'» ‹# i›",
        "- «'item # no'» ‹# j›",
        'g: «|+2 »‹# k›«',
        '   x # no',
        '',
        '   y # no»',
        'h: «>1',
        '  z # no»',
        "--- «'doc # no'» ‹# l›",
        "it's: here ‹# m›",
        '‹#cloud-config›',
        '',
      ].join('\n'),
    ],
    ['Cargo.toml', "'x", undefined],
    ['Cargo.toml', '"\\"', undefined],
    ['Cargo.toml', '"""\n"""', '«"""\n"""»'],
    ['Cargo.toml', '#:schema ', '⟪#:schema ⟫'],
    ['a.sh', "'", undefined],
    ['A.SH', '""', '«""»'],
    ['A.SH', '\n#!', '\n‹#!›'],
    ['a.bash', '""`', undefined],
    ['a.sh', '"$"', '«"$"»'],
    ['a.sh', '\\ #', '«\\ »#'],
    ['a.bash', '" ("', '«" ("»'],
    ['a.bash', "$'\\'", undefined],
    ['a.sh', '"" \'\'', '«""» «\'\'»'],
    ['a.sh', '"`"`"', undefined],
    ['a.bash', '<<"E"', undefined],
    ['a.bash', '"$(()"', undefined],
    ['a.bash', '<<"E]"', undefined],
    ['a.sh', '"$("\n")"', '«"$("\n")"»'],
    ['a.sh', '"${\n#""}"', '«"${\n#""}"»'],
    ['a.bash', "<<'EOF'\n\tEOF", undefined],
    ['a.bash', "<<-'EOF'\n\tEOF", "«<<-'EOF'\n\tEOF»"],
    ['a.sh', '"$(case $v in )"', undefined],
    ['a.sh', '"$(case v in "";[sac)"', undefined],
    ['a.sh', '"""$(case v in "";case x in;esac)"', undefined],
  ];
  for (const [file, text, want] of cases) assert.equal(marked(file, text), want, `${file}: ${JSON.stringify(text)}`);
});

test('comments: SQL, C, make, Dockerfile and .env at the edges of their strings and comments (§105)', () => {
  // (a dollar quote and a body read as SQL, a digit separator, a raw string's prefix, a define, a recipe's line, a comment kept after a blank, a value's quotes; undefined: a text that does not close, or that reads two ways)
  const cases: [string, string, string | undefined][] = [
    ['a.sql', '$x$', undefined],
    ['a.sql', "'\\''", undefined],
    ['b.sql', "''''``$$$$", "«''''»«``»«$$$$»"],
    ['b.sql', "''``[]]$$$$", "«''»«``»[]]«$$$$»"],
    ['b.sql', 'DO LANGUAGEql $$--$$', 'DO LANGUAGEql «$$--$$»'],
    ['b.sql', 'DO LANGUAGE plpgsql $$--$$', 'DO LANGUAGE plpgsql «$$»‹--›«$$»'],
    ['b.sql', 'LANGUAGE sql $body$--$body$', 'LANGUAGE sql «$body$--$body$»'],
    [
      'b.sql',
      [
        'SELECT 1; -- c',
        'SELECT e\'x\\\'y -- no\'; /*+ hint */ SELECT "a""b -- no", \'c\'\'d -- no\', `e``f -- no`, [g]]h -- no];',
        'CREATE PROCEDURE p() LANGUAGE sql AS $body$ SELECT 1; -- d',
        '$body$;',
        'DO LANGUAGE plpgsql $$ BEGIN -- e',
        'END $$;',
        "CREATE FUNCTION q() RETURNS int LANGUAGE 'plpgsql' AS $$ /* f */ BEGIN RETURN 1; END $$;",
        'SELECT $a$ -- no $a$, $_1$x$_1$;',
        'SELECT x$y$z; --- g',
        '--h',
        '-- name: Q :many',
        '--+migrate Up',
        '-- migrate:up',
        '--liquibase formatted',
        '-- changeset a:1',
        '-- rollback x',
        '-- precondition-x',
        '-- validCheckSum: 1',
        '-- ignoreLines:1',
        '-- comment: x',
        '/*! 50001 x */',
        '[open',
        '',
      ].join('\n'),
      [
        'SELECT 1; ‹-- c›',
        'SELECT «e\'x\\\'y -- no\'»; ⟪/*+ hint */⟫ SELECT «"a""b -- no"», «\'c\'\'d -- no\'», «`e``f -- no`», «[g]]h -- no]»;',
        'CREATE PROCEDURE p() LANGUAGE sql AS «$body$ SELECT 1; »‹-- d›«',
        '$body$»;',
        'DO LANGUAGE plpgsql «$$ BEGIN »‹-- e›«',
        'END $$»;',
        "CREATE FUNCTION q() RETURNS int LANGUAGE «'plpgsql'» AS «$$ »‹/* f */›« BEGIN RETURN 1; END $$»;",
        'SELECT «$a$ -- no $a$», «$_1$x$_1$»;',
        'SELECT x$y$z; ‹--- g›',
        '--h',
        '⟪-- name: Q :many⟫',
        '--+migrate Up',
        '⟪-- migrate:up⟫',
        '--liquibase formatted',
        '⟪-- changeset a:1⟫',
        '⟪-- rollback x⟫',
        '⟪-- precondition-x⟫',
        '⟪-- validCheckSum: 1⟫',
        '⟪-- ignoreLines:1⟫',
        '⟪-- comment: x⟫',
        '⟪/*! 50001 x */⟫',
        '[open',
        '',
      ].join('\n'),
    ],
    ['A.C', '""', '«""»'],
    ['a.c', "'*", "'*"],
    ['a.h', '"\n"', undefined],
    ['a.h', "'\\'", "'\\'"],
    ['a.h', "0''", "0''"],
    ['a.h', " 0''", " 0''"],
    ['a.h', "c1''", "c1«''»"],
    ['a.h', 'xR"("', 'xR«"("»'],
    ['a.cpp', '""R"("', undefined],
    ['a.h', 'R" R"(', 'R«" R"»('],
    ['a.c', '/*fallcthrough*/', '‹/*fallcthrough*/›'],
    ['a.mk', '$', '$'],
    ['a.mk', '$\n', '$\n'],
    ['Makefile', '\t\\\n', '«\t\\\n»'],
    ['Makefile', '$(i', undefined],
    ['GNUmakefile', '${}', '«${}»'],
    ['GNUmakefile', '#\\\\\n', '‹#\\\\›\n'],
    ['GNUmakefile', '=\n #', '=\n ‹#›'],
    ['GNUmakefile', '= #\n', '= ⟪#⟫\n'],
    ['GNUmakefile', '=$$# ', '=«$$»‹# ›'],
    ['GNUmakefile', 'edefine ', 'edefine '],
    ['GNUmakefile', 'X = a \\\n  b # c', 'X = a «\\\n»  b ⟪# c⟫'],
    ['GNUmakefile', 'override define', undefined],
    ['GNUmakefile', 'define\nendefendef', undefined],
    [
      'GNUmakefile',
      [
        'define ',
        'define ',
        'endef',
        'endef',
      ].join('\n'),
      [
        '«define ',
        'define ',
        'endef',
        'endef»',
      ].join('\n'),
    ],
    ['AX.DOCKERFILE', '\t#', '\t‹#›'],
    ['Dockerfile.dev', '"n', '"n'],
    ['Dockerfile.dev', "'\\''\n'", "«'\\'»'\n'"],
    ['x.dockerfile', '<<~<<-X\nX', '<<~«<<-X\nX»'],
    ['Dockerfile', 'RUN echo "a \\" b"', 'RUN echo «"a \\" b"»'],
    ['x.env', "'# ", "'# "],
    ['.env.prod', 'C=`', undefined],
    ['.env', "'A='", "'A='"],
    ['.env.prod', "D ='", undefined],
    ['.env.prod', 'B="\n"', 'B=«"\n"»'],
    ['.env.prod', "export A='", undefined],
  ];
  for (const [file, text, want] of cases) assert.equal(marked(file, text), want, `${file}: ${JSON.stringify(text)}`);
});

test('comments: Java, Kotlin, Scala, Swift, C#, R and Ruby at the edges of their strings and comments (§105)', () => {
  // (a template, an interpolator's $, a raw string's quotes, a verbatim or raw C# string, R's raw strings, Ruby's ?x, $', % literals, here-documents, =begin and __END__; undefined: a text that does not close, or that reads two ways)
  const cases: [string, string, string | undefined][] = [
    ['A.java', "'\\'", undefined],
    ['a.kts', '"$"', '«"$"»'],
    ['a.kts', '"\\"', undefined],
    ['a.kts', "'\\'", undefined],
    ['a.kts', '"?{"', '«"?{"»'],
    ['a.kts', '""\'\n\'', undefined],
    ['a.kt', '""-"\n"""', undefined],
    ['a.scala', '"\n"', undefined],
    ['a.sc', '"$"', '«"$"»'],
    ['a.sc', "'a'", "«'a'»"],
    ['a.scala', '"""a', undefined],
    ['a.scala', 's"$"', undefined],
    ['a.scala', 's"${"', undefined],
    ['a.sc', '"""""""', '«"""""""»'],
    ['a.scala', 's"${""{""}"', undefined],
    ['Package.swift', '"\n"', undefined],
    ['b.swift', '"\\""', '«"\\""»'],
    ['a.swift', '"\\("")', undefined],
    ['b.swift', '"\\(()"', undefined],
    ['Package.swift', '""""""x#""', '«""""""»x#«""»'],
    ['Package.swift', '//swift-tools-version:', '⟪//swift-tools-version:⟫'],
    ['Package.swift', '// swift-tools-version:', '⟪// swift-tools-version:⟫'],
    ['a.cs', '$"{"', undefined],
    ['a.cs', '$$""', '«$$""»'],
    ['a.cs', '"}"""', '«"}"»«""»'],
    ['a.cs', '""""""', undefined],
    ['a.cs', '@"}"""', '«@"}"""»'],
    ['a.cs', '"""o""""', '«"""o""""»'],
    ['a.cs', '\'\\\'"/"""', undefined],
    ['a.cs', '"""o"""x$""', '«"""o"""»x$«""»'],
    ['a.r', '# ', '‹# ›'],
    ['a.r', '\n#!', '\n‹#!›'],
    ['a.r', '#!/', '⟪#!/⟫'],
    ['a.R', 'r"("', undefined],
    ['a.r', 'r"{"', undefined],
    ['a.r', 'br"("', 'br«"("»'],
    ['a.r', 'r"-{}-"', '«r"-{}-"»'],
    ['a.r', 'R\'[]\'r""', '«R\'[]\'»r«""»'],
    ['Gemfile', "'", undefined],
    ['a.gemspec', '?', '?'],
    ['a.gemspec', "$'", "«$'»"],
    ['a.rb', '?I', '«?I»'],
    ['a.gemspec', '?\\', undefined],
    ['a.gemspec', '#!/', '⟪#!/⟫'],
    ['a.gemspec', '%<>', '«%<>»'],
    ['a.gemspec', '%{}', '«%{}»'],
    ['Vagrantfile', "'\\'", undefined],
    ['a.ru', '/\\/', undefined],
    ['a.rb', '?EG', '?EG'],
    ['a.rb', 'l#!', 'l‹#!›'],
    ['a.rb', 'o%(', 'o%('],
    ['a.rb', '%"#"', '«%"#"»'],
    ['a.gemspec', '%{#{', undefined],
    ['a.gemspec', 'pb?:', 'pb?:'],
    ['a.rb', '<<X\nX', '«<<X\nX»'],
    ['a.ru', '`${/`', '«`${/`»'],
    ['a.rb', 'x <<A', undefined],
    ['a.gemspec', '""x<<y', '«""»x<<y'],
    ['a.rb', ' =begin', ' =begin'],
    ['a.gemspec', '__END__', '«__END__»'],
    ['a.rb', 'x = <<A\nb', undefined],
    ['a.gemspec', '""\n__END__\n', '«""»\n«__END__\n»'],
    ['a.gemspec', '#-*-coding:', '⟪#-*-coding:⟫'],
    ['a.rb', '=begin\n=end\n', '‹=begin\n=end›\n'],
    ['a.gemspec', '#warn_indent:', '⟪#warn_indent:⟫'],
    ['a.gemspec', '=begin \n=end ', '‹=begin \n=end ›'],
  ];
  for (const [file, text, want] of cases) assert.equal(marked(file, text), want, `${file}: ${JSON.stringify(text)}`);
});

test('comments: which files a scan reads, by their names (§105)', () => {
  // a name's case where a tool does not care, a dotfile, a file name alone; not a name with more after it
  const files: [string, boolean][] = [
    ['A.CSs', true],
    ['A.SCSS', true],
    ['A.SVG', true],
    ['B.SQL', true],
    ['Containerfile', true],
    ['TOX.INI', true],
    ['.editorconfigx', false],
    ['.Gemfile', false],
    ['.Makefile', false],
    ['a.cssx', false],
    ['a.goi', false],
    ['a.htmli', false],
    ['A.javai', false],
    ['a.mbts', false],
    ['a.mkc', false],
    ['a.mlc', false],
    ['a.pys', false],
    ['a.rb.bak', false],
    ['a.scssi', false],
    ['a.sh.bak', false],
    ['a.sqls', false],
    ['A.YMLC', false],
    ['aDockerfile.dev', false],
    ['Cargo.tomls', false],
    ['GNUmakefiles', false],
    ['Rakefilex', false],
    ['setup.cfgs', false],
    ['x.dockerfilex', false],
    ['x.env.prod', false],
    ['a.ts.orig', false],
  ];
  for (const [file, read] of files) {
    assert.equal(marked(file, ''), read ? '' : undefined, file);
    assert.equal(lexes(file), read, file);
  }
  assert.equal(lexes('a.ts'), true);
  assert.equal(lexes('a.txt'), false);
  // one text in two files of no extension (Makefile, Gemfile), each by its own scan
  assert.equal(marked('Makefile', 'x = "#"'), 'x = "‹#"›');
  assert.equal(marked('Gemfile', 'x = "#"'), 'x = «"#"»');
  // a JS file with .ts in its name has no types; a CSS has no line comment, whatever the text
  assert.equal(lexOf('a.ts.js', 'f()')?.types, undefined);
  assert.equal(marked('a.css', 'Stryker was here!'), 'Stryker was here!');
});

test('comments: what JS/TS lexOf gives besides comments: strings, types, modules, const enums, routines (§105)', () => {
  // strings: with a template in the text, every string literal (not a number)
  assert.deepEqual(parts('a.js', "const a = 'x', b = 1, c = `y`;"), { types: undefined, strings: ["'x'", '`y`'], modules: [], constEnums: undefined, routines: [], statements: ["const a = 'x', b = 1, c = `y`;"] });
  assert.equal(parts('a.js', 'function g() {}')?.types, undefined);
  // a type whole, not the types in it; a member's ! or ?; as, satisfies, <T>x; types sorted by where they start
  assert.deepEqual(parts('a.ts', 'let u: Y<G> = 1;')?.types, [': Y<G>']);
  assert.deepEqual(parts('a.ts', 'class K { d!: D; e?: E }')?.types, ['!: D', '?: E']);
  assert.deepEqual(parts('a.ts', 'x satisfies T; <T>y;')?.types, [' satisfies T', ['<T>', TYPE_PRE]]);
  assert.deepEqual(parts('a.ts', 'const v = x as unknown as T;')?.types, [' as unknown', ' as T']);
  assert.deepEqual(parts('a.mts', 'let a: A;')?.types, [': A']);
  // a decorated class, member or parameter: its annotations may be emitted (TYPE_META), not its type parameters, nor a function body's
  assert.deepEqual(parts('a.ts', '@d class K { m<X>(): R { const z: Z = 1; } }')?.types, ['<X>', [': R', TYPE_META], ': Z']);
  assert.deepEqual(parts('a.ts', 'class A { @d m(x: X) {} n(y: Y) {} }\nclass B { m(@d x: X) {} }\nclass C { m(x: X) {} }')?.types, [[': X', TYPE_META], [': Y', TYPE_META], [': X', TYPE_META], ': X']);
  // a member's modifiers, each; abstract members whole
  assert.deepEqual(parts('a.ts', 'class A { private m() {} private readonly x = 1 }')?.types, [['private', TYPE_PRE], ['private', TYPE_PRE], ['readonly', TYPE_PRE]]);
  // type-only imports and exports, a specifier's type; a namespace of types only whole, one with a value not
  const mods = "import type { A } from 'a';\nimport { type B, c } from 'b';\nexport { type C, d } from 'c';\nimport { e } from 'e';\nexport { f } from 'f';\nexport * from 'g';";
  assert.deepEqual(parts('a.ts', mods)?.types, ["import type { A } from 'a';", 'type B', 'type C']);
  assert.deepEqual(parts('a.ts', mods)?.modules, mods.split('\n'));
  assert.deepEqual(parts('a.ts', 'namespace N { export type Q = 1 }\nnamespace M { export type Q = 1; export const r = 1 }')?.types, ['namespace N { export type Q = 1 }', 'export type Q = 1;']);
  // const enums: an exported one once, not declare's (a type)
  const enums = parts('a.ts', 'export const enum X { A }\ndeclare const enum D { B }\nconst enum C { E }');
  assert.deepEqual([enums?.constEnums, enums?.types], [['export const enum X { A }', 'const enum C { E }'], ['declare const enum D { B }']]);
  // routines: methods but decorated or abstract ones, instance fields, a class expression's, functions (exported or not)
  const r = parts('a.ts', 'class A { @d m() {} n() {} y = 1; static s = 1 }\nabstract class B { abstract m(): void; abstract p: number; n() {} }\nconst e = class { m() {} z = 1 };\nfunction f() {}\nexport function g() {}');
  assert.deepEqual(r?.routines, ['n() {}', 'y = 1;', 'n() {}', 'm() {}', 'z = 1', 'function f() {}', 'export function g() {}']);
  assert.deepEqual(r?.types, [['abstract', TYPE_PRE], 'abstract m(): void;', 'abstract p: number;']);
  // codeByLine: types stay but with types; a blank between two words a type parted; a comment's blanks by its own rule there too
  assert.deepEqual(code('a.ts', 'let a: A = 1;'), ['let a: A = 1;']);
  assert.deepEqual(codeByLine('a.ts', 'function f() { return<T>x }', false, true), ['function f() { return x }']);
  assert.deepEqual(codeByLine('a.ts', 'function f(/* x */ b: B) {}', false, true), ['function f( b) {}']);
  // a /// of words with a # in it is a doc comment, not //#
  assert.deepEqual(code('a.ts', '///#\nlet a = 1;'), ['', 'let a = 1;']);
});

test('comments: JS/TS at the edges: comments a tool reads, types by their blanks, holes, class fields (§105)', () => {
  // a /*#__PURE__*/ or a bundler's magic comment kept only as a block, a magic word before its colon after blanks
  const kept: [string, string, string][] = [
    ['a.js', 'f(); // x /*#__PURE__*/', 'f(); ‹// x /*#__PURE__*/›'],
    ['a.js', '/* #__PURE__ */ f();', '⟪/* #__PURE__ */⟫ f();'],
    ['a.js', 'import(/* webpackChunkName: "a" */ \'a\');', 'import(⟪/* webpackChunkName: "a" */⟫ \'a\');'],
    ['a.js', "import(/* webpackPrefetch : true */ 'a');", "import(⟪/* webpackPrefetch : true */⟫ 'a');"],
    ['a.js', "const s = 'a\\\nb';", "const s = «'a\\\nb'»;"],
    ['a.ts', 'class /* abstract */ A {}', 'class ‹/* abstract */› A {}'],
    ['a.tsx', 'const a = <b>hi</b>, c = `y`;', 'const a = <b>hi</b>, c = «`y`»;'],
  ];
  for (const [file, text, want] of kept) assert.equal(marked(file, text), want, `${file}: ${JSON.stringify(text)}`);
  // a comment's blanks are tabs too
  assert.deepEqual(code('a.js', 'a\t/* x */\t+b;'), ['a +b;']);
  // types: an interface as a default export, a modifier after a decorator, a non-null with type arguments,
  // blanks inside a member's ? and before an annotation, a class expression's implements
  assert.deepEqual(parts('a.ts', 'export default interface I {}')?.types, ['export default interface I {}']);
  assert.deepEqual(parts('a.ts', 'class A { @readonly private x = 1 }')?.types, [['private', TYPE_PRE]]);
  assert.deepEqual(parts('a.ts', 'f!<T>();')?.types, ['!', '<T>']);
  assert.deepEqual(parts('a.ts', 'class K { e ? : E }')?.types, ['? : E']);
  assert.deepEqual(parts('a.ts', 'let x : T;')?.types, [': T']);
  assert.deepEqual(parts('a.ts', 'const C = class implements I {};')?.types, ['implements I', 'I']);
  // a class that is not abstract: no abstract word is its, not even one in a comment
  assert.deepEqual(parts('a.ts', 'class /* abstract */ A {}')?.types, []);
  // a hole in an array pattern; an accessor field and an arrow-function field
  assert.deepEqual(parts('a.ts', 'const [, a] = b;')?.types, []);
  assert.deepEqual(parts('a.ts', 'class A { private accessor x = 1 }'), { types: [['private', TYPE_PRE]], strings: [], modules: [], constEnums: [], routines: ['private accessor x = 1'], statements: ['class A { private accessor x = 1 }'] });
  assert.deepEqual(parts('a.ts', 'class A { static /* readonly */ x = 1 }')?.types, []);
  assert.deepEqual(parts('a.ts', 'class A { static f = () => {} }')?.routines, []);
});

test("comments: YAML's -'a', Ruby's ?\\ and its escapes, a comment next to a TS type (§107)", () => {
  // YAML: - ? : are indicators before a blank; right after them a quote is in a plain scalar, and a # after
  // a blank there is a comment. A quote right after the : of a JSON-like key opens (in a flow collection)
  const cases: [string, string, string | undefined][] = [
    ['a.yaml', "-'a # b'", "-'a ‹# b'›"],
    // (a quote read open here closed on a string after it, and its text was a comment: a change to it selected nothing)
    ['a.yaml', "x: -'a\ny: 'b # c'", "x: -'a\ny: «'b # c'»"],
    ['a.yaml', '-"a # b"', '-"a ‹# b"›'],
    ['a.yml', "?'a # b'", "?'a ‹# b'›"],
    ['a.yaml', "a:'b # c'", "a:'b ‹# c'›"],
    ['a.yaml', "x-'y'", "x-'y'"],
    ['a.yaml', "- 'a # b'", "- «'a # b'»"],
    ['a.yaml', "? 'a # b'", "? «'a # b'»"],
    ['a.yaml', "a: 'b # c'", "a: «'b # c'»"],
    ['a.yaml', '{"a":\'b # c\'}', '{«"a"»:«\'b # c\'»}'],
    ['a.yaml', "['a':'b # c']", "[«'a'»:«'b # c'»]"],
    ['a.yaml', '{[a]:"b # c"}', '{[a]:«"b # c"»}'],
    // (a block scalar wants a blank after the : all the same)
    ['a.yaml', '"a":| # b', '«"a"»:| ‹# b›'],
    // Ruby: ?\ and its escape (\C-x, \M-x, \cx and both, \u, \x, octal) or one character, a line break too;
    // at the text's end it does not close (a # in an escape is no comment: `, 1]` was one)
    ['a.rb', 'x = ?\\', undefined],
    ['a.rb', 'x = [?\\C-#, 1] # c', 'x = [«?\\C-#», 1] ‹# c›'],
    ['a.rb', 'x = ?\\M-\\C-# # c', 'x = «?\\M-\\C-#» ‹# c›'],
    ['a.rb', 'x = ?\\c# # c', 'x = «?\\c#» ‹# c›'],
    ['a.rb', 'x = ?\\C-\\M-# # c', 'x = «?\\C-\\M-#» ‹# c›'],
    ['a.rb', 'x = ?\\M-\\\\ # c', 'x = «?\\M-\\\\» ‹# c›'],
    ['a.rb', 'x = ?\\u0023 # c', 'x = «?\\u0023» ‹# c›'],
    ['a.rb', 'x = ?\\u{23} # c', 'x = «?\\u{23}» ‹# c›'],
    ['a.rb', 'x = ?\\x23 # c', 'x = «?\\x23» ‹# c›'],
    ['a.rb', 'x = ?\\101 # c', 'x = «?\\101» ‹# c›'],
    ['a.rb', 'x = ?\\# # c', 'x = «?\\#» ‹# c›'],
    ['a.rb', 'x = ?\\\n# c', 'x = «?\\\n»‹# c›'],
    ['a.rb', 'x = ?\\ # c', 'x = «?\\ »‹# c›'],
    ['a.rb', 'x = ?\\n # c', 'x = «?\\n» ‹# c›'],
    // (a / with a \ after it opens a regular expression, not a ?\)
    ['a.rb', 'x = /\\d/ # c', 'x = «/\\d/» ‹# c›'],
  ];
  for (const [file, text, want] of cases) assert.equal(marked(file, text), want, `${file}: ${JSON.stringify(text)}`);
  // TS: a comment next to a type is one of the blanks the type takes, on either side
  const ts = (text: string) => codeByLine('a.ts', text, false, true);
  assert.deepEqual(ts('let x /* c */: T;'), ['let x;']);
  assert.deepEqual(ts('let x /* c */ : T;'), ['let x;']);
  assert.deepEqual(ts('let x : T;'), ['let x;']);
  assert.deepEqual(ts('class A { x /* c */?: T }'), ['class A { x }']);
  assert.deepEqual(ts('f /* c */<T>();'), ['f();']);
  assert.deepEqual(ts('class A { private /* c */ x = 1 }'), ['class A { x = 1 }']);
  assert.deepEqual(ts('class A { private /* a */ /* b */ x = 1 }'), ['class A { x = 1 }']);
  assert.deepEqual(ts('class A { private x = 1 }'), ['class A { x = 1 }']);
  assert.deepEqual(ts('class A { private readonly x = 1 }'), ['class A { x = 1 }']);
  // (two words stay apart; a type with blanks after it keeps them; a comment over lines keeps its line
  // break; a comment before code, or a type after a type, takes no blank from the code)
  assert.deepEqual(ts('function f() { return<T>/* c */x }'), ['function f() { return x }']);
  assert.deepEqual(ts('let /* c */ x: T;'), ['let x;']);
  assert.deepEqual(ts('f!<T>();'), ['f();']);
  assert.deepEqual(ts('let x: T /* c */;'), ['let x ;']);
  assert.deepEqual(ts('let x /* c\n */: T;'), ['let x', ';']);
  // any language: comments one after another are one blank, as one comment is
  assert.deepEqual(code('a.js', 'f(x /* a */ /* b */, y);'), code('a.js', 'f(x /* a */, y);'));
  assert.deepEqual(code('a.js', 'f(x/* a *//* b */, y);'), ['f(x , y);']);
  assert.deepEqual(code('a.js', 'f(x /* a */, y /* b */, z);'), ['f(x , y , z);']);
  assert.deepEqual(code('a.js', '/* c */ x;'), [' x;']);
  assert.deepEqual(code('a.c', 'int x /* a */ /* b */ = 1;'), ['int x = 1;']);
  assert.deepEqual(code('a.sql', 'select 1 /* a */ /* b */ from t'), ['select 1 from t']);
});
