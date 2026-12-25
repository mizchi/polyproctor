import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeByLine, commentSpans, commentsOf, cutOut, lexes, lexOf, squeezeOf, stringEdges, stringTails, TYPE_META, TYPE_PRE, union } from '../src/comments.ts';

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
  assert.deepEqual(code('a.js', js), ['function g(url){', '  if(/^https?:\\/\\//.test(url))return 1;', "  const s='http://x';f();", '  return`a // b', '${s}`;', '}']);
  // ones a tool reads: code (the environment comment in two pieces: Vitest reads it in any text of
  // a test file, a string too, and runs the file in jsdom, as mutation/ runs these tests in Vitest)
  const kept = ['#!/usr/bin/env node', '/** @vitest' + '-environment jsdom */', '/// <reference types="node" />', 'export const a=/*#__PURE__*/g();//# sourceMappingURL=a.js.map'].join('\n');
  assert.deepEqual(code('a.ts', kept), kept.split('\n'));
  // a /// of words is a doc comment, as in Rust (§88): no tool reads it
  assert.deepEqual(code('a.ts', '/// The bulk threshold.\n///<amd-module name="a"/>\nexport const BULK = 5;'), ['', '///<amd-module name="a"/>', 'export const BULK=5;']);
  // a comment and the blanks around it are one blank; its line breaks stay
  assert.deepEqual(code('a.js', 'f(a /* x */ ,b); x = a/**/+b;'), ['f(a,b);x=a+b;']);
  assert.deepEqual(code('a.ts', 'const a = 1; /* x\ny */ const b = 2;'), ['const a=1;', 'const b=2;']);
  assert.equal(commentSpans('a.js', 'const = ;'), undefined);
  assert.equal(commentSpans('a.php', '<?php // x'), undefined);
  // commentSpans: those that run nothing; all: the ones a tool reads too
  assert.deepEqual(commentSpans('a.go', '//go:build x\n// c'), [[13, 17]]);
  assert.deepEqual(commentSpans('a.go', '//go:build x\n// c', true), [[0, 12], [13, 17]]);
});

test('comments: Python, its strings, f-strings and directives', () => {
  const py = ['#!/usr/bin/env python', '# -*- coding: utf-8 -*-', "x = f\"{d['#']}\" # c", "y = '''a # b", "# c''' # d", 's = f"{x:#x}"  # e', '# f'].join('\n');
  assert.deepEqual(code('a.py', py), ['#!/usr/bin/env python', '# -*- coding: utf-8 -*-', "x=f\"{d['#']}\"", "y='''a # b", "# c'''", 's=f"{x:#x}"', '']);
  assert.equal(code('a.py', "x = 'open\ny = 1"), undefined);
});

test('comments: Go, Rust, MoonBit, OCaml', () => {
  const go = ['package a', '//go:embed x', 'var q = `', 'SELECT // no', '` // yes', "var r = '/' // c", '/* b */ var z = "//"'].join('\n');
  assert.deepEqual(code('a.go', go), ['package a', '//go:embed x', 'var q=`', 'SELECT // no', '`', "var r='/'", 'var z="//"']);
  // an example compares its // Output: (code); cgo's preamble is C
  assert.deepEqual(code('a_test.go', 'package a\n\n// F prints 1.\nfunc ExampleF() {\n\tfmt.Println(1) // one\n\t// Output: 1\n}\n\n// a helper\nfunc g() {}'), ['package a', '', '', 'func ExampleF() {', '\tfmt.Println(1) // one', '\t// Output: 1', '}', '', '', 'func g(){}']);
  assert.equal(code('a.go', 'package a\n\n// #include <stdio.h>\nimport "C"'), undefined);
  const rs = ['/// doc', "fn f<'a>(x: &'a str) -> char { let s = r#\"// \"no\" \"#; '/' } // c", "/* a /* nested */ b */ let c = '\\'';", "let e = '😀'; // x"].join('\n');
  // doc comments are comments: ppr runs no doc tests
  assert.deepEqual(code('a.rs', rs), ['', "fn f<'a>(x:&'a str)->char{let s=r#\"// \"no\" \"#;'/'}", "let c='\\'';", "let e='😀';"]);
  const mbt = ['let s = "\\{f("//")}" // c', 'let m =', '  #| raw // not', '  $| \\{x} // not', '/// doc', "let c = '/' // y"].join('\n');
  assert.deepEqual(code('a.mbt', mbt), ['let s = "\\{f("//")}"', 'let m =', '  #| raw // not', '  $| \\{x} // not', '', "let c = '/'"]);
  const ml = ['let x\' = 1 (* a "*)" b *) let c = \'"\' (* d *)', 'let s = {|(* no *)|} (** doc *)'].join('\n');
  assert.deepEqual(code('a.ml', ml), ["let x'=1 let c='\"'", 'let s={|(* no *)|}']);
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
  // C: a // a backslash continues (kept: gcc's -Wcomment warns about it, §123); a digit separator, a char, a raw string; GCC's fallthrough kept
  const c = ["int a = 1'000; // c \\", ' still c', "char q = '\"'; /* d */ const char *s = \"// no\"; // e", 'auto r = R"x(a // no', ')" )x"; // f', '/* fallthrough */'].join('\n');
  assert.deepEqual(code('a.c', c), ["int a=1'000;// c \\", ' still c', "char q='\"';const char*s=\"// no\";", 'auto r=R"x(a // no', ')" )x";', '/* fallthrough */']);
  assert.equal(marked('a.c', c.split('\n').slice(0, 3).join('\n')), "int a = 1'000; ⟪// c \\\n still c⟫\nchar q = «'\"'»; ‹/* d */› const char *s = «\"// no\"»; ‹// e›");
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
  assert.deepEqual(code('A.java', 'String a = """\n  // no\n  """; // c\nchar q = \'"\'; /* d */ String s = "// no \\" /* no"; // e\n//DEPS a:b:1'), ['String a="""', '  // no', '  """;', 'char q=\'"\';String s="// no \\" /* no";', '//DEPS a:b:1']);
  assert.equal(code('A.java', 'int x = 1; // \\u000a x = 2;'), undefined);
  // Kotlin: a template's own strings, a raw string (no escapes), nested block comments
  assert.deepEqual(code('a.kt', 'val a = "${"/*"} // no" // c\nval r = """\\ // no\n""" /* d /* e */ */\nval c = \'"\' // f'), ['val a="${"/*"} // no"', 'val r="""\\ // no', '"""', "val c='\"'"]);
  // Scala: an interpolator's ${...} and $$, a symbol, a raw string's trailing quote; scala-cli's //> using kept
  assert.deepEqual(code('a.scala', 'val a = s"${x + "}"} $$ // no" // c\nval b = \'sym // d\nval r = """a\\""" // e\n//> using scala 3'), ['val a = s"${x + "}"} $$ // no"', "val b = 'sym", 'val r = """a\\"""', '//> using scala 3']);
  // Swift: raw strings by their # count, \(...) with its own strings, a multi-line string
  assert.deepEqual(code('a.swift', 'let a = #"a "b" // no"# // c\nlet t = ##"x "# // no"## // d\nlet b = "\\(f("x // no")) // no" // e\nlet m = """\n// no\n"""'), ['let a = #"a "b" // no"#', 'let t = ##"x "# // no"##', 'let b = "\\(f("x // no")) // no"', 'let m = """', '// no', '"""']);
  // \(...) with brackets and braces of its own inside it (§96: only its parens were tested)
  assert.deepEqual(code('b.swift', 'let c = "\\(a[i]) // no" // f\nlet d = "\\(g { [1][0] }) // no" // g\nlet e = "\\(h(["(": 1])) // no" // h'), ['let c = "\\(a[i]) // no"', 'let d = "\\(g { [1][0] }) // no"', 'let e = "\\(h(["(": 1])) // no"']);
  // C#: verbatim ("" a quote), interpolated ({{ a brace), both, raw
  assert.deepEqual(code('a.cs', 'var a = @"a "" // no"; // c\nvar b = $"{x} // no {{"; // d\nvar i = $@"{y}"" // no"; // e\nvar r = """raw "" // no"""; // f'), ['var a=@"a "" // no";', 'var b=$"{x} // no {{";', 'var i=$@"{y}"" // no";', 'var r="""raw "" // no""";']);
  // a raw interpolated string's holes are code: a string in one may hold the quotes that close it; $$ holes open with {{ ({ is text)
  assert.deepEqual(code('a.cs', 'var h = $"""a {f(""" // no """)} b // no"""; // c\nvar d = $$"""{ "x" {{g("}")}} // no """; /* d */\nvar m = $"""\n  {x}\n  // no\n  """;'), ['var h=$"""a {f(""" // no """)} b // no""";', 'var d=$$"""{ "x" {{g("}")}} // no """;', 'var m=$"""', '  {x}', '  // no', '  """;']);
  // R: a raw string, a string over lines, a `name`; roxygen's @export kept, its prose not
  assert.deepEqual(code('a.R', "x <- r\"(# no)\" # c\n#' @export\n#' doc\ny <- 'a # no\nb' # d\n`a # no` <- 1"), ['x<-r"(# no)"', "#' @export", '', "y<-'a # no", "b'", '`a # no`<-1']);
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
    ['A.LESS', true],
    ['A.HTML', true],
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
    ['a.lessc', false],
    ['a.svgz', false],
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
    ['a.ktx', false],
    ['a.kt.txt', false],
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
  assert.deepEqual(code('a.ts', 'let a: A = 1;'), ['let a:A=1;']);
  assert.deepEqual(codeByLine('a.ts', 'function f() { return<T>x }', false, true), ['function f(){return x}']);
  assert.deepEqual(codeByLine('a.ts', 'function f(/* x */ b: B) {}', false, true), ['function f(b){}']);
  // a /// of words with a # in it is a doc comment, not //#
  assert.deepEqual(code('a.ts', '///#\nlet a = 1;'), ['', 'let a=1;']);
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
  assert.deepEqual(code('a.js', 'a\t/* x */\t+b;'), ['a+b;']);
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
    // (out of a flow collection, a value right after the : is an error, a block scalar's too: §110)
    ['a.yaml', '"a":| # b', undefined],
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
  assert.deepEqual(ts('class A { x /* c */?: T }'), ['class A{x}']);
  assert.deepEqual(ts('f /* c */<T>();'), ['f();']);
  assert.deepEqual(ts('class A { private /* c */ x = 1 }'), ['class A{x=1}']);
  assert.deepEqual(ts('class A { private /* a */ /* b */ x = 1 }'), ['class A{x=1}']);
  assert.deepEqual(ts('class A { private x = 1 }'), ['class A{x=1}']);
  assert.deepEqual(ts('class A { private readonly x = 1 }'), ['class A{x=1}']);
  // (two words stay apart; a type with blanks after it keeps them; a comment over lines keeps its line
  // break; a comment before code, or a type after a type, takes no blank from the code)
  assert.deepEqual(ts('function f() { return<T>/* c */x }'), ['function f(){return x}']);
  assert.deepEqual(ts('let /* c */ x: T;'), ['let x;']);
  assert.deepEqual(ts('f!<T>();'), ['f();']);
  assert.deepEqual(ts('let x: T /* c */;'), ['let x;']);
  assert.deepEqual(ts('let x /* c\n */: T;'), ['let x', ';']);
  // any language: comments one after another are one blank, as one comment is
  assert.deepEqual(code('a.js', 'f(x /* a */ /* b */, y);'), code('a.js', 'f(x /* a */, y);'));
  assert.deepEqual(code('a.js', 'f(x/* a *//* b */, y);'), ['f(x,y);']);
  assert.deepEqual(code('a.js', 'f(x /* a */, y /* b */, z);'), ['f(x,y,z);']);
  assert.deepEqual(code('a.js', '/* c */ x;'), ['x;']);
  assert.deepEqual(code('a.c', 'int x /* a */ /* b */ = 1;'), ['int x=1;']);
  assert.deepEqual(code('a.sql', 'select 1 /* a */ /* b */ from t'), ['select 1 from t']);
});

test("comments: blanks between tokens that are no code, a comment's too; Ruby's ?\\ and YAML's JSON-like values as the tools read them (§110)", () => {
  // a comment put where no blank was, before a ; or a ), is the same code as the code without it
  for (const t of ['let x /* c */;', 'let x ;', 'let x;', 'let  x;']) assert.deepEqual(code('a.js', t), ['let x;'], t);
  assert.deepEqual(codeByLine('a.ts', 'let x: T /* c */;', false, true), ['let x;']);
  assert.deepEqual(code('a.js', 'f( a , b ) ;'), code('a.js', 'f(a,/* c */b);'));
  assert.deepEqual(code('a.js', 'if (x) { y(); }'), ['if(x){y();}']);
  // a comment first on its line: its indent stays (any language)
  assert.deepEqual(code('a.js', '  /* c */ x;\n\t/* a */ /* b */y;'), ['  x;', '\ty;']);
  assert.deepEqual(code('a.css', '  /* c */ b { }'), ['  b { }']);
  // between two words or two quotes a blank stays (one), next to a mark where the two make one token too (§115): `a - -b` is no `a --b`
  assert.deepEqual(code('a.js', 'x = a - -b;'), ['x=a- -b;']);
  assert.deepEqual(code('a.js', 'y = a - --b;'), ['y=a- --b;']);
  assert.deepEqual(code('a.js', 'x  =\t a ?.[ 0 ]  ? [ 1 ] : 2;'), ['x=a?.[0]?[1]:2;']);
  assert.deepEqual(code('a.js', 'x = "a" ;'), ['x="a";']);
  assert.deepEqual(code('a.py', 'x = "a" "b"'), ['x="a" "b"']);
  // [ [, ] ] and ; ; stay apart where they are one token (R's [[, C and C++'s attributes, OCaml's ;;), not elsewhere (§115); R's ]] is two ] to its parser (§120)
  assert.deepEqual(code('a.R', 'x[[ 1 ]] ; y[ x[1] ]'), ['x[[1]];y[x[1]]']);
  assert.deepEqual(code('a.cpp', '[[nodiscard]] int f ( ) ; for (; ;) {} int a[ [] { return 0; }() ];'), ['[[nodiscard]]int f();for(;;){}int a[ []{return 0;}()];']);
  assert.deepEqual(code('a.js', 'x = [ [1] ]; for (; ;) {}'), ['x=[[1]];for(;;){}']);
  assert.deepEqual(code('a.ml', 'let x = ( * ) ;; let y = [| 1 |] ; ;'), ['let x=( * );;let y=[|1|]; ;']);
  // blanks in a text stay: strings, templates (not in their ${}, code), regular expressions, JSX text, a comment a tool reads
  assert.deepEqual(code('a.js', 'f( "a ( b" , `c ( ${ d } )` , / ( e /g );'), ['f("a ( b",`c ( ${d} )`,/ ( e /g);']);
  assert.deepEqual(code('a.js', 'w(`${f({ a, b })}`);'), code('a.js', 'w(`${f({ a,/* c */b })}`);'));
  assert.deepEqual(code('a.jsx', 'x = <a b="c ( d">{e} ( f ) {g}</a> ;'), ['x=<a b="c ( d">{e} ( f ) {g}</a>;']);
  assert.deepEqual(code('a.js', '#!/usr/bin/env -S node ( a )\n//# sourceMappingURL=a( b ).map'), ['#!/usr/bin/env -S node ( a )', '//# sourceMappingURL=a( b ).map']);
  assert.deepEqual(code('a.go', '//go:build ( linux )\npackage a'), ['//go:build ( linux )', 'package a']);
  assert.deepEqual(code('a.py', 'print ( f"{ x = }" , r"a ( b" )'), ['print(f"{ x = }",r"a ( b")']);
  // a Go example's body (its output is compared), a C preprocessor's lines (`#define f (x)` is no `#define f(x)`); C#'s are tokens to Roslyn (§120)
  assert.deepEqual(code('a_test.go', 'func ExampleF() {\n\tf( 1 )\n\t// Output: a ( b )\n}\nfunc g ( ) { }'), ['func ExampleF() {', '\tf( 1 )', '\t// Output: a ( b )', '}', 'func g(){}']);
  assert.deepEqual(code('a.c', '#define f (x) x\n#define g( x ) \\\n  ( x )\n %: define h ( x )\nint y = f ( 1 );'), ['#define f (x) x', '#define g( x ) \\', '  ( x )', ' %: define h ( x )', 'int y=f(1);']);
  assert.deepEqual(code('a.cs', '# if ( A || B ) // c\n#define C\n#endif\nvoid F ( ) { }'), ['#if(A||B)', '#define C', '#endif', 'void F(){}']);
  // (a # in a string over lines is no directive)
  assert.deepEqual(code('a.cpp', 'auto s = R"(\n#x ( y )\n)" ;'), ['auto s=R"(', '#x ( y )', ')";']);
  // Kotlin's `names` (a test's), OCaml's quoted extensions are texts, and no comment opens in them
  assert.deepEqual(code('a.kt', 'fun `adds ( two ) items` ( ) { }'), ['fun`adds ( two ) items`(){}']);
  assert.equal(marked('a.kt', 'fun `a//b`() {} // c'), 'fun «`a//b`»() {} ‹// c›');
  assert.equal(marked('a.kt', 'val x = `a'), undefined);
  assert.equal(marked('a.ml', 'let x = {%sql| a (* b |} (* c *)'), 'let x = «{%sql| a (* b |}» ‹(* c *)›');
  assert.equal(marked('a.ml', 'let x = {%foo.Bar bar| a |} |bar} (* c *)'), 'let x = «{%foo.Bar bar| a |} |bar}» ‹(* c *)›');
  assert.equal(marked('a.ml', '{%%foo|a (* b|}'), '«{%%foo|a (* b|}»');
  assert.equal(marked('a.ml', '(* {%foo| *) |} *) x'), '‹(* {%foo| *) |} *)› x');
  // a language whose blanks may be code keeps them: Ruby's `foo [1]`, Swift's, CSS's `a [x]`
  for (const [f, t] of [['a.rb', 'foo [1] ; foo (1)'], ['a.swift', 'f ( x )'], ['a.css', 'a [x] { b : c ; }'], ['a.yaml', 'a: [ 1 ]'], ['a.mbt', 'f ( x )']]) assert.deepEqual(code(f, t), [t], f);
  const cases: [string, string, string | undefined][] = [
    // Ruby: ?\ with an escape Ruby takes, a # after it a comment
    ['a.rb', 'x = ?\\u{} # c', 'x = «?\\u{}» ‹# c›'],
    ['a.rb', 'x = ?\\u{ 41\t} # c', 'x = «?\\u{ 41\t}» ‹# c›'],
    ['a.rb', 'x = ?\\u{10FFFF} # c', 'x = «?\\u{10FFFF}» ‹# c›'],
    ['a.rb', 'x = ?\\c\\M-a # c', 'x = «?\\c\\M-a» ‹# c›'],
    ['a.rb', 'x = ?\\M-\\c? # c', 'x = «?\\M-\\c?» ‹# c›'],
    ['a.rb', 'x = ?\\C-? # c', 'x = «?\\C-?» ‹# c›'],
    ['a.rb', 'x = ?\\C-  # c', 'x = «?\\C- » ‹# c›'],
    ['a.rb', 'x = ?\\C-\\x41 # c', 'x = «?\\C-\\x41» ‹# c›'],
    ['a.rb', 'x = ?\\M-\\\n# c', 'x = «?\\M-\\\n»‹# c›'],
    ['a.rb', 'x = ?\\é # c', 'x = «?\\é» ‹# c›'],
    ['a.rb', 'x = ?\\8 # c', 'x = «?\\8» ‹# c›'],
    // and one it does not: a prefix twice, \C or \M without its -, \u or \x without digits, a code point too
    // big, a surrogate's, two, a control or a multibyte character after \C- or \M-, \u after them
    ['a.rb', 'x = ?\\C # c', undefined],
    ['a.rb', 'x = ?\\Ma # c', undefined],
    ['a.rb', 'x = ?\\C-\\C-a # c', undefined],
    ['a.rb', 'x = ?\\M-\\M-a # c', undefined],
    ['a.rb', 'x = ?\\c\\C-a # c', undefined],
    ['a.rb', 'x = ?\\M-\\C-\\M-a # c', undefined],
    ['a.rb', 'x = ?\\C-\\u0041 # c', undefined],
    ['a.rb', 'x = ?\\M-é # c', undefined],
    ['a.rb', 'x = ?\\C-\x01 # c', undefined],
    ['a.rb', 'x = ?\\C-\x7f # c', undefined],
    ['a.rb', 'x = ?\\C-\\', undefined],
    ['a.rb', 'x = ?\\u # c', undefined],
    ['a.rb', 'x = ?\\u123 # c', undefined],
    ['a.rb', 'x = ?\\uD800 # c', undefined],
    ['a.rb', 'x = ?\\u{DFFF} # c', undefined],
    ['a.rb', 'x = ?\\u{110000} # c', undefined],
    ['a.rb', 'x = ?\\u{1234567} # c', undefined],
    ['a.rb', 'x = ?\\u{41 42} # c', undefined],
    ['a.rb', 'x = ?\\u{41\n} # c', undefined],
    ['a.rb', 'x = ?\\x # c', undefined],
    // YAML: right after the : of a JSON-like key, a value in a flow collection (over lines too); in a block one, an error
    ['a.yaml', '{\n"a":\'b # c\'\n}', '{\n«"a"»:«\'b # c\'»\n}'],
    ['a.yaml', 'x: [\n  {"a":\'b # c\'}\n]', 'x: [\n  {«"a"»:«\'b # c\'»}\n]'],
    ['a.yaml', '- [a, "b":\'c # d\'] # e', '- [a, «"b"»:«\'c # d\'»] ‹# e›'],
    ['a.yaml', '"a":\'b # c\'', undefined],
    ['a.yaml', 'x: [1]\n"a":"b"', undefined],
    ['a.yaml', '[a]:"b"', undefined],
    // (a [ in a plain scalar opens none: `k: a[1] "b":"c"` is a plain scalar, read as unknown)
    ['a.yaml', 'k: a[1] "b":"c"', undefined],
    // after a [ { or , out of a flow collection, a quote is a plain scalar's: a # after a blank is a comment
    ['a.yaml', 'k: a, "b # c"', 'k: a, "b ‹# c"›'],
    ['a.yaml', 'k: a[ "b # c"]', 'k: a[ "b ‹# c"]›'],
    ['a.yaml', 'k: &x ["b # c"]', 'k: &x [«"b # c"»]'],
    ['a.yaml', 'k:\n  ["b # c"] # d', 'k:\n  [«"b # c"»] ‹# d›'],
  ];
  for (const [file, text, want] of cases) assert.equal(marked(file, text), want, `${file}: ${JSON.stringify(text)}`);
});

test("comments: a string's blanks at a line's ends are its, a blank line in one a line of it (§110)", () => {
  const edges = (file: string, text: string) => {
    const e = stringEdges(lexOf(file, text)!, text);
    return { tail: [...e.tail.keys()], head: [...e.head] };
  };
  // a template's text: its blanks before a break, a blank line, an indent after a break; not a ${}'s, nor code's
  const js = 'f(`a  \n\n   \n  b ${x(\n    1,  \n  )}  \n`);  \n';
  assert.deepEqual(edges('a.js', js), { tail: [0, 1, 2, 5], head: [2, 3] });
  assert.deepEqual(code('a.js', js), ['f(`a  ', '', '   ', '  b ${x(', '    1,', '  )}  ', '`);', '']);
  // (a line with no blanks before its break, one whose blanks are a comment's or code's: trimmed as before)
  assert.deepEqual(edges('a.js', 'f(`a\nb`) /* c */\n'), { tail: [], head: [] });
  // a \r is the break's (a template's value has none)
  assert.deepEqual(code('a.js', 'f(`a \r\nb`);\r\n'), ['f(`a ', 'b`);', '']);
  // a string's blank line, a raw string's, a block scalar's, a here-document's
  assert.deepEqual(edges('a.py', 's = """a \n\n"""\nt = 1  \n'), { tail: [0, 1], head: [] });
  assert.deepEqual(edges('a.go', 'var s = `a\n\t\n\tb`\n'), { tail: [1], head: [1, 2] });
  assert.deepEqual(edges('a.yaml', 'k: |\n  a  \n\n  b\n'), { tail: [1, 2], head: [1, 3] });
  assert.deepEqual(edges('a.sh', 'cat <<EOF\na  \n\nEOF\n'), { tail: [1, 2], head: [] });
  // TS: with types, a template literal type's are what type stripping erases
  const tt = 'type A = `a  \n\nb`;\nconst s = `c  \nd`;\n';
  assert.deepEqual([...stringTails(lexOf('a.ts', tt)!, tt, true)], [3]);
  assert.deepEqual([...stringTails(lexOf('a.ts', tt)!, tt, false)], [0, 1, 3]);
  assert.deepEqual(codeByLine('a.ts', tt, false, true), ['', '', '', 'const s=`c  ', 'd`;', '']);
});

test("comments: a line string's end, lexOf's texts and own strings, cutOut before the squeeze, a preprocessor's lines (§110's mutants)", () => {
  const edges = (file: string, text: string) => {
    const e = stringEdges(lexOf(file, text)!, text);
    return { tail: [...e.tail.keys()], head: [...e.head] };
  };
  // a string that runs to its line's end (MoonBit's #|, a block scalar's last line): the blanks before its break, or the text's end, are its
  const mbt = 'let s =\n  #| a  \n  #| b\n';
  assert.deepEqual(edges('a.mbt', mbt), { tail: [1], head: [] });
  assert.deepEqual(code('a.mbt', mbt), ['let s =', '  #| a  ', '  #| b', '']);
  assert.deepEqual(edges('a.yaml', 'k: |\n  a  \nc: d'), { tail: [1], head: [1] });
  assert.deepEqual(code('a.yaml', 'k: |\n  a  '), ['k: |', '  a  ']);
  // a \r is the break's, in a line's blanks or as a blank line's all; a string's line goes on with a \ (no tail), its next line's indent is its
  assert.deepEqual(edges('a.js', "x = 'a\\\r\nb';"), { tail: [], head: [] });
  assert.deepEqual(edges('a.js', 'x = `a\r\n\r\nb`;'), { tail: [1], head: [] });
  assert.deepEqual(edges('a.js', 'x = "a\\\n  b";'), { tail: [], head: [1] });
  // a template in a template's ${}: its lines too, in order; a text that starts with a break
  assert.deepEqual(edges('a.js', 'x = `a${`b  \nc`}d  \ne`;'), { tail: [0, 1], head: [] });
  assert.deepEqual(code('a.js', '\nx = ` \n`;'), ['', 'x=` ', '`;']);
  assert.deepEqual(code('a.js', '\n  x;'), ['', '  x;']);
  // with types, a tail whose break is before a type's stays
  const tt = 'const s = `a  \nb`;\ntype A = 1;\n';
  assert.deepEqual([...stringTails(lexOf('a.ts', tt)!, tt, true)], [0]);
  // and a decorated class's template literal type, code that stripping keeps, keeps its tail
  const td = '@d class A { x: `a  \nb` = 1 }';
  assert.deepEqual([...stringTails(lexOf('a.ts', td)!, td, true)], [0]);
  assert.deepEqual(codeByLine('a.ts', td, false, true), ['@d class A{x:`a  ', 'b`=1}']);
  // texts (where blanks are kept): a string, a template's (not its ${}), a template literal type's, a regular expression, JSX text; no number, no hashbang
  const js = '#!/bin/node\nf(1, "a", `b${c}d`, /e/);';
  assert.deepEqual(lexOf('a.js', js)!.squeeze!.keep.map(([a, b]) => js.slice(a, b)), ['"a"', 'b', 'd', '/e/']);
  assert.deepEqual(code('a.ts', 'type A = `a${ B }`;'), ['type A=`a${B}`;']);
  // own (where a line's break can be a string's): a template's text, a string; no regular expression, no JSX text (with a template in the text or none)
  assert.deepEqual(lexOf('a.js', 'x = /a/; `b`;')!.own!.map(([a, b]) => 'x = /a/; `b`;'.slice(a, b)), ['b']);
  assert.equal(marked('a.js', 'x = /a/; `b`;'), 'x = /a/; «`b`»;');
  assert.deepEqual(code('a.jsx', 'x = <a>b  \n</a>;'), ['x=<a>b', '</a>;']);
  assert.deepEqual(code('a.jsx', 'x = <a>b  \n</a>; `c`;'), ['x=<a>b', '</a>;`c`;']);
  // squeezeOf: the comments a tool reads kept too, but with all
  const hb = '#!/bin/node\n// c\nf( 1 );';
  const l = lexOf('a.js', hb)!;
  assert.deepEqual([squeezeOf(l)!.keep, squeezeOf(l, true)!.keep], [[[0, 11]], []]);
  assert.deepEqual([union([[0, 2], [2, 4]]), union([[3, 4], [0, 1]]), union([[0, 5], [1, 2]])], [[[0, 4]], [[0, 1], [3, 4]], [[0, 5]]]);
  // a word's character: any but ASCII (no DEL: a mark)
  assert.deepEqual(code('a.py', 'print( é )'), ['print(é)']);
  assert.deepEqual(code('a.py', 'f(x \x7f é é)'), ['f(x\x7fé é)']);
  // a preprocessor's lines: C's and C#'s, no Rust attribute's; a line after a string's, after another's; a \ that does not end its line
  assert.deepEqual(code('a.rs', '#[derive ( Debug )]\nstruct A ;'), ['#[derive(Debug)]', 'struct A;']);
  assert.deepEqual(code('a.c', 'int x;\nint y = f ( 1 );'), ['int x;', 'int y=f(1);']);
  assert.deepEqual(code('a.c', '#include "a.h"\n#define f (x) x'), ['#include "a.h"', '#define f (x) x']);
  assert.deepEqual(code('a.c', '#define f(x) "\\n"\nint y = f ( 1 );'), ['#define f(x) "\\n"', 'int y=f(1);']);
  // TS: an optional's ? goes with its type, a comment between them too (§115)
  assert.deepEqual(codeByLine('a.ts', 'function f(a?/* c */: T, b /* d */?: T) {}', false, true), ['function f(a,b){}']);
  assert.deepEqual(codeByLine('a.ts', 'class A { a?/* c */: T; b!/* e */ /* f */: T; c?: T }', false, true), ['class A{a;b;c}']);
  // TS: a decorated class's annotation is code (its type is emitted), a type assertion first on its line keeps the indent, a type to the text's end
  assert.deepEqual(codeByLine('a.ts', '@d class A { x: T }', false, true), ['@d class A{x:T}']);
  assert.deepEqual(codeByLine('a.ts', '  <T>x;', false, true), ['  x;']);
  assert.deepEqual(codeByLine('a.ts', 'type A = "a"', false, true), ['']);
  // cutOut before the squeeze (as a language with none reads it): a type takes the blanks on one side, a comment next to it is one of them
  const bare = (text: string) => {
    const lx = lexOf('a.ts', text)!;
    return cutOut(text, commentSpans('a.ts', text)!, lx.types!.filter((t) => !(t[2] & TYPE_META)));
  };
  const cases: [string, string][] = [
    ['let x /* c */: T;', 'let x;'],
    ['let x/* c */: T;', 'let x;'],
    ['let x /* c */ : T;', 'let x;'],
    ['let x : T;', 'let x;'],
    ['let x: T = 1;', 'let x = 1;'],
    ['class A { x /* c */?: T }', 'class A { x }'],
    ['f /* c */<T>();', 'f();'],
    ['class A { private /* c */ x = 1 }', 'class A { x = 1 }'],
    ['class A { private/* c */x = 1 }', 'class A { x = 1 }'],
    ['class A { private /* a */ /* b */ x = 1 }', 'class A { x = 1 }'],
    ['class A { private x = 1 }', 'class A { x = 1 }'],
    ['class A { private readonly x = 1 }', 'class A { x = 1 }'],
    ['function f() { return<T>/* c */x }', 'function f() { return x }'],
    ['let /* c */ x: T;', 'let x;'],
    ['f!<T>();', 'f();'],
    ['let x: T /* c */;', 'let x ;'],
    ['let x /* c\n */: T;', 'let x \n;'],
    ['import { type a } from "b";', 'import { } from "b";'],
  ];
  for (const [text, want] of cases) assert.equal(bare(text), want, text);
  // readings: a } closes a YAML flow collection; Ruby's ?\C- with an octal escape, OCaml's blanks after an extension's name, Kotlin's `name` with a \ and none over lines
  assert.equal(marked('a.yaml', 'x: {a: b}\n"c":"d # e"'), undefined);
  assert.equal(marked('a.yaml', 'x: [a]\n"c":"d # e"'), undefined);
  assert.equal(marked('a.yaml', 'a":c'), 'a":c');
  assert.equal(marked('a.rb', 'x = [?\\C-\\01, 1] # c'), 'x = [«?\\C-\\01», 1] ‹# c›');
  assert.equal(marked('a.ml', 'let x = {%foo  bar| a (* b |bar} (* c *)'), 'let x = «{%foo  bar| a (* b |bar}» ‹(* c *)›');
  assert.equal(marked('a.kt', 'fun `a\\`() {} // c'), 'fun «`a\\`»() {} ‹// c›');
  assert.equal(marked('a.kt', 'val x = `a\n` // c'), undefined);
});

test('comments: blanks and comments next to a mark, as each language makes its tokens (§115)', () => {
  // a comment put next to a mark where no blank was is the same code as the code without it
  const same: [string, string, string][] = [
    ['a.js', 'x = a+b;', 'x = a/* c */+b;'],
    ['a.ts', 'let x: T = a*b;', 'let x: T = a /* c */ * /* d */ b;'],
    ['a.go', 'x := a+b', 'x := a/* c */+b'],
    ['a.rs', 'let x = a+b;', 'let x = a/* c /* d */ */+b;'],
    ['a.ml', 'let x = a+b', 'let x = a(* c *)+b'],
    ['A.java', 'x = a+b;', 'x = a/* c */+b;'],
    ['a.kt', 'val x = a+b', 'val x = a/* c */+b'],
    ['a.cs', 'x = a+b;', 'x = a/* c */+b;'],
    ['a.c', 'x = a+b;', 'x = a/* c */+b;'],
    ['a.py', 'x = a+b', 'x = a + b'],
  ];
  for (const [f, a, b] of same) assert.deepEqual(code(f, b), code(f, a), f);
  // but not where the two marks make one token, a number goes on, or a mark and a word make one
  const apart: [string, string, string][] = [
    // JS: ++, --, an HTML-like comment's <!-- and -->, // before a regular expression, a number's . and exponent, ?. before a digit, a private name, a decorator, !=
    ['a.js', 'x = a + +b, y = a - --b, z = a < !--b, w = a-- > b;', 'x=a+ +b,y=a- --b,z=a< !--b,w=a-- >b;'],
    ['a.js', 'x = a / /re/.lastIndex, y = 1 .toFixed(), z = 1.5 .x, w = a ? .5 : 1, v = 1e3 - 1, u = x1e -1;', 'x=a/ /re/.lastIndex,y=1 .toFixed(),z=1.5 .x,w=a? .5:1,v=1e3-1,u=x1e-1;'],
    ['a.ts', 'class A { #x = 1; @ d m() { return #x in this; } }', 'class A{#x=1;@ d m(){return #x in this;}}'],
    ['a.ts', 'let x: A<B<C> > = [], y = a! == b;', 'let x:A<B<C> > =[],y=a! ==b;'],
    // Python: no -- (a--b is a - -b), but ** // := ; a backslash's line
    ['a.py', 'x = a - -b; y = a * * b; z = 1 .real; w = a / / b; v = a : = b; u = (1 + \\\n  2)', 'x=a--b;y=a* *b;z=1 .real;w=a/ /b;v=a: =b;u=(1+ \\\n  2)'],
    ['a.go', 'x := a < -b; y := a & ^b; z := 0x1p -2', 'x:=a< -b;y:=a& ^b;z:=0x1p -2'],
    // Rust: a raw name's r#, an attribute's #[, .., a tuple's field, an exponent's sign
    ['a.rs', 'let x = r #y; # [a] let w = 0 .. 10 + t. 0 + 1e +5 + 1e+ 5;', 'let x=r #y;# [a]let w=0 .. 10+t. 0+1e +5+1e+ 5;'],
    // OCaml: any two of its operators' marks ($ one), a label's ~ and ?, a type's :, [|
    ['a.ml', 'let x = a = - b let y = f ~ x ?y : z let v = a $ b let w = [ | 1. +. 2. | ]', 'let x=a= -b let y=f ~ x ?y : z let v=a$b let w=[ |1. +. 2. | ]'],
    ['A.java', 'x = a >> > b; @ Override void f () {}', 'x=a>> >b;@Override void f(){}'],
    // Kotlin: a ? or ! or @ by its blanks (a label's return@l, as?, !!)
    ['a.kt', 'return @l x; val y = a ?. b !! .c; x as ? T; val z = a - -b', 'return @l x;val y=a ?.b !! .c;x as ? T;val z=a- -b'],
    // C#: a verbatim string's or name's @
    ['a.cs', 'var x = @ "a" + @ if + (a ? .5 : 1);', 'var x=@ "a"+@ if+(a?.5:1);'],
    // C: /* after a /, a pp-number's exponent (a text's first too), ->, a digraph's <:, a universal character name's \\u; but != and ! as any mark
    ['a.c', 'x = a / *p + 0xe +1 + a - > b; int *p = & x;', 'x=a/ *p+0xe +1+a- >b;int*p=&x;'],
    ['a.c', '1e +5 + 1e- 5;', '1e +5+1e- 5;'],
    // a number's . before a word (0. f is the number 0., Rust's s.0. f its field 0., but x1. f no number), next to a quote
    // that opens or closes no string (Rust's lifetime, OCaml's type variable, a char's quote an edit broke: ' @' is no '@',
    // at the text's start too), but a name's x'
    ['a.c', '0. f + 1. f + 1.f + x1. f;', '0. f+1. f+1.f+x1.f;'],
    ['a.rs', "let y: &'static str = s.0. f(); fn g<'a>(x: & 'a T) {}", "let y:&'static str=s.0. f();fn g<'a>(x:& 'a T){}"],
    ['a.ml', "let c = ' @' let f (x : ' a) = x'", "let c= ' @' let f(x : ' a)=x'"],
    ['a.ml', "' @' = c", "' @' =c"],
    ['a.c', 'if (a != b) x = !y; y = 0x1e *2 + (\\ u00e9);', 'if(a!=b)x=!y;y=0x1e*2+(\\ u00e9);'],
    ['a.cpp', 'std :: vector < std :: vector < int > > v = a < :: b;', 'std::vector<std::vector<int> >v=a< ::b;'],
    // R: % in % is one token (its blanks too: no %in%) and is.na one name, as its parser reads them (§120)
    ['a.R', 'x <- a % in % b; y <- is.na (x); z <- f( -1)', 'x<-a% in %b;y<-is.na(x);z<-f(-1)'],
    // a language whose blanks stay (Swift): a comment is one blank, after a bracket too
    ['a.swift', 'f(/* c */ x)', 'f( x)'],
    // a word and a quote: two tokens but for a string's prefix (Python's), or where a word and a quote may be one (Rust, C++, OCaml); two quotes stay apart
    ['a.js', "import a from 'a'; x = `b` in c, y = typeof `d`;", "import a from'a';x=`b`in c,y=typeof`d`;"],
    ['a.py', 'x = r "a" if f "b" else "c" "d"; y = rb "e" or xr "f" or "" "g"; z = bar "h"', 'x=r "a"if f "b"else"c" "d";y=rb "e"or xr"f"or"" "g";z=bar"h"'],
    ['a.go', 'import _ "a"', 'import _"a"'],
    ['A.java', 'return "a" + \'b\';', 'return"a"+\'b\';'],
    ['a.rs', 'let x = r "a"; let y = b \'c\';', 'let x=r "a";let y=b \'c\';'],
    ['a.cpp', 'auto x = L "a" + "b" _s;', 'auto x=L "a"+"b" _s;'],
    ['a.ml', "let y = x 'a'", "let y=x 'a'"],
  ];
  for (const [f, t, want] of apart) assert.equal(codeByLine(f, t, false)?.join('\n'), want, `${f}: ${t}`);
});

test('comments: C# and R as Roslyn and R\'s parser read their tokens (§120)', () => {
  // each pair is the same code to the language's own reader (Roslyn 5.13, R 4.3.3) or not, and so it is here
  const rows: [string, string, string, boolean][] = [
    // C#: ?. and ?[ are two tokens Roslyn joins (a? .b is a?.b), a directive's line is tokens (# if X is #if X), a word and a quote two
    ['a.cs', 'x = a?.b + c?[0];', 'x = a? .b + c? [0];', true],
    ['a.cs', '#if X\n#endif', '# if X\n# endif', true],
    ['a.cs', '#pragma warning disable CS1, CS2', '#pragma  warning disable CS1,CS2', true],
    ['a.cs', '#define X // c\nclass A{}', '#define X\nclass A{}', true],
    ['a.cs', 'var x = F<T> () + (a is "a" or "b" ? 1 : 2);', 'var x=F<T>()+(a is"a"or"b"?1:2);', true],
    // but no /* */ opens on a directive's line, $ "x" is no $"x", "x" u8 no "x"u8, ?? = no ??=, and #: keeps its line
    ['a.cs', '#pragma warning disable', '#pragma/* c */warning disable', false],
    ['a.cs', '#if X\n#endif', '#if X /* c */\n#endif', false],
    ['a.cs', '#nullable enable', '#nullable enable /* c */', false],
    ['a.cs', 'var x = $"a" + @$"b";', 'var x = $ "a" + @$"b";', false],
    ['a.cs', 'var x = "a"u8;', 'var x = "a" u8;', false],
    ['a.cs', 'a ??= b;', 'a ?? = b;', false],
    ['a.cs', '#:package A@1', '#:package A @1', false],
    ['a.cs', '#:package A  B\nclass C{}', '#:package A B\nclass C{}', false],
    ['a.cs', 'var s = @"\n#: a";', 'var s = @"\n#: a" ;', true],
    ['a.cs', 'var y = "a"u8x;', 'var y = "a" u8x;', false],
    ['a.cs', 'var y = "a"xu8 + $x"b";', 'var y = "a" xu8 + $x "b";', true],
    ['a.cs', 'var x = "a"u8', 'var x = "a" u8', false],
    // a line ends where Roslyn's does: a /* */ after a CR, U+2028 or U+0085 is on the next line, a NBSP is a blank
    ['a.cs', '#nullable enable\r\nclass A{}', '#nullable enable\r/* c */\nclass A{}', true],
    ['a.cs', 'class A{}\r#if X\r#endif', 'class A{}\r#if X /* c */\r#endif', false],
    ['a.cs', 'class A{}\u2028#if X\u2028#endif', 'class A{}\u2028#if X /* c */\u2028#endif', false],
    ['a.cs', 'class A{}\u0085#if X\u0085#endif', 'class A{}\u0085#if X /* c */\u0085#endif', false],
    ['a.cs', '#if X\n#endif\nclass A{}', '#if X\n#endif\n/* c */class A{}', true],
    ['a.cs', '\u00a0#if X\n#endif', '\u00a0#if X /* c */\n#endif', false],
    // a // comment ends there too (a CRLF's \r in it)
    ['a.cs', 'x = 1; // c\ry = 2;', 'x = 1; // c\ry = 3;', false],
    ['a.cs', 'x = 1; // c\u2028y = 2;', 'x = 1; // c\u2028y = 3;', false],
    ['a.cs', 'x = 1; // c\u0085y = 2;', 'x = 1; // c\u0085y = 3;', false],
    ['a.cs', 'x = 1; // c\u2029y = 2;', 'x = 1; // c\u2029y = 3;', false],
    ['a.cs', 'x = 1; // c\r\ny = 2;', 'x = 1; // d\r\ny = 2;', true],
    // R: a blank by <- [[ ] $ @ ! is no code (its ]] is two ] tokens), nor a comment after an operator %...%
    ['a.R', 'x <- a + b', 'x<-a+b', true],
    ['a.R', 'y <- a[[1] ] + a $ b + a @ b', 'y<-a[[1]]+a$b+a@b', true],
    ['a.R', 'z <- ! !a; f <- function (a) a', 'z<-!!a;f<-function(a)a', true],
    ['a.R', 'y <- a %#% b # c', 'y <- a %#% b', true],
    // but a # in %...% opens no comment, <-, %in%, [[, ::, |>, -> are one token each, is.na and ..1 one name, r"(...)" one string, 1e-3 one number
    ['a.R', 'y <- a %#% b', 'y <- a %#% c', false],
    ['a.R', 'x<-1', 'x< -1', false],
    ['a.R', 'is.na(x)', 'is .na(x)', false],
    ['a.R', 'a%in%b', 'a% in%b', false],
    ['a.R', 'a[[1]]', 'a[ [1]]', false],
    ['a.R', 'r"(a)"', 'r "(a)"', false],
    ['a.R', '1e-3', '1e -3', false],
    ['a.R', 'a::b', 'a: :b', false],
    ['a.R', 'a|>f()', 'a| >f()', false],
    ['a.R', 'a->b', 'a- >b', false],
    ['a.R', '..1', '. .1', false],
    ['a.R', '(a\n%#% b)', '(a\n%#% c)', false],
  ];
  for (const [f, a, b, same] of rows) assert.equal(JSON.stringify(code(f, a)) === JSON.stringify(code(f, b)), same, `${f}: ${a} | ${b}`);
  // texts R's parser takes not: a % with no % after it on its line is not known (an unclosed string's way), a word before a string is two tokens
  assert.equal(code('a.R', 'x <- 5 % 2'), undefined);
  assert.equal(code('a.R', 'x <- 5 % 2 # c\ny <- a %% b'), undefined);
  // its % stops at its line's end, a % after it (in a comment) no closer; a %...% is so with a line after it
  assert.equal(code('a.R', 'x <- 5 % 2\ny # 100%'), undefined);
  assert.deepEqual(code('a.R', 'x <- a %in% b\ny <- 1'), ['x<-a%in%b', 'y<-1']);
  assert.deepEqual(code('a.R', 'xr "a"; rx "b"; r "c"'), ['xr"a";rx"b";r "c"']);
  assert.deepEqual(code('a.cs', 'x = 1; // c\r\ny = 2;\r\n'), ['x=1;', 'y=2;', '']);
});

test("comments: C's blanks in a macro call's arguments, which a macro's #x reads (§117), as the squeeze keeps them (§120's mutants)", () => {
  // [file, a, b, the same code]: in a call that may be a macro's (a name, or a call's `)`, before its `(`), a blank between tokens stays one blank, but at the outer parentheses' edges
  const rows: [string, string, string, boolean][] = [
    ['a.c', 'puts(SHOW(a + b)); s = "x";', 'puts(SHOW(a+b)); s = "x";', false],
    ['a.c', 'SHOW (a + b);', 'SHOW (a+b);', false],
    ['a.c', 'factory()(a + b);', 'factory()(a+b);', false],
    ['a.c', 'show\\\n(a + b);', 'show\\\n(a+b);', false],
    ['a.c', 'show\\\r\n(a + b);', 'show\\\r\n(a+b);', false],
    ['a.c', 'show(")", a+b);', 'show(")", a +b);', false],
    ['a.c', 'SHOW(f(a ) + b);', 'SHOW(f(a) + b);', false],
    ['a.c', 'SHOW(f(a) + b);', 'SHOW(f(a)+b);', false],
    ['a.c', 'notif(a + b);', 'notif(a+b);', false],
    ['a.c', 'iffy(a + b);', 'iffy(a+b);', false],
    // a stray \ is a token to the preprocessor, and a macro's #x reads it (clang: "\(a + b)"); only a line break after one goes on
    ['a.c', 'puts(S(\\(a + b)));', 'puts(S(\\(a+ b)));', false],
    ['a.c', 'SHOW( a + b );', 'SHOW(a + b);', true],
    ['a.c', 'SHOW(a  +  b);', 'SHOW(a + b);', true],
    // no call's: after if and while, or a mark
    ['a.c', 'if (a + b) x = 1; while (a + b) f( x );', 'if (a+b) x=1; while (a+b) f(x);', true],
    ['a.c', 'y =(a + b)*2;', 'y=(a+b)*2;', true],
    ['a.c', 'x = (a + b);', 'x=(a+b);', true],
  ];
  for (const [f, a, b, same] of rows) assert.equal(JSON.stringify(code(f, a)) === JSON.stringify(code(f, b)), same, `${f}: ${a} | ${b}`);
});

test("comments: a line comment ends where the language's own reader ends its line (§121)", () => {
  const breaks: Record<string, string> = { CR: '\r', NEL: '\u0085', LS: '\u2028', PS: '\u2029', FF: '\f' };
  // [file, a line with a comment, the line after a break, the breaks that end the comment]: the next line is code after those, the comment's after another (the same code if it changes)
  const rows: [string, string, string, string[]][] = [
    // CPython, javac, kotlinc (its loader reads \r\n? as \n), scalac, swiftc, clang and gcc, less: a \r ends one, U+0085, U+2028, U+2029 and a form feed not
    ['a.py', 'x = 1 # c', 'y = 2', ['CR']],
    ['a.java', 'x = 1; // c', 'y = 2;', ['CR']],
    ['a.kt', 'val x = 1 // c', 'val y = 2', ['CR']],
    ['a.scala', 'val x = 1 // c', 'val y = 2', ['CR']],
    ['a.swift', 'let x = 1 // c', 'let y = 2', ['CR']],
    ['a.c', 'int x = 1; // c', 'int y = 2;', ['CR']],
    ['a.cpp', 'int x = 1; // c', 'int y = 2;', ['CR']],
    ['a.less', '@x: 1; // c', '@y: 2;', ['CR']],
    // dart-sass: a form feed too
    ['a.scss', '$x: 1; // c', '$y: 2;', ['CR', 'FF']],
    // Roslyn: a \r, U+0085, U+2028 and U+2029 (§120)
    ['a.cs', 'x = 1; // c', 'y = 2;', ['CR', 'NEL', 'LS', 'PS']],
    // go, rustc, Ruby, bash and dash, GNU make, BuildKit's Dockerfile parser and R: a \n alone
    ['a.go', 'x := 1 // c', 'y := 2', []],
    ['a.rs', 'let x = 1; // c', 'let y = 2;', []],
    ['a.rb', 'x = 1 # c', 'y = 2', []],
    ['a.sh', 'x=1 # c', 'y=2', []],
    ['Makefile', 'x = 1# c', 'y = 2', []],
    ['Dockerfile', '# c', 'RUN a 2', []],
    ['a.R', 'x <- 1 # c', 'y <- 2', []],
  ];
  for (const [f, line, next, ends] of rows) {
    for (const [k, t] of Object.entries(breaks)) {
      const a = code(f, line + t + next);
      assert.notEqual(a, undefined, `${f} ${k}`);
      assert.equal(JSON.stringify(a) === JSON.stringify(code(f, line + t + next.replace(/\d/, '9'))), !ends.includes(k), `${f} ${k}`);
    }
    // a CRLF ends it in each
    assert.notDeepEqual(code(f, `${line}\r\n${next}`), code(f, `${line}\r\n${next.replace(/\d/, '9')}`), `${f} CRLF`);
  }
  // [file, a line with a comment, the line after a break, the breaks after which the text is not known]: its readers differ there, or reject it; the comment goes on over another
  const unknown: [string, string, string, string[]][] = [
    // libyaml, go-yaml and PyYAML end it at a \r, U+0085, U+2028 and U+2029, js-yaml at a \r, the yaml package at none
    ['a.yaml', 'a: 1 # c', 'b: 2', ['CR', 'NEL', 'LS', 'PS']],
    // tomllib rejects a \r in a comment; PostgreSQL ends a -- comment there, SQLite not; configparser's read() an INI line, git config not
    ['a.toml', 'a = 1 # c', 'b = 2', ['CR']],
    ['a.sql', 'select 1; -- c', 'select 2;', ['CR']],
    ['a.ini', '; c', 'a = 2', ['CR']],
    // python-dotenv ends a line at a \r, dotenv at a \r, U+2028 and U+2029, godotenv and util.parseEnv at none; moonc rejects all three
    ['a.env', '# c', 'B=2', ['CR', 'LS', 'PS']],
    ['a.mbt', 'let x = 1 // c', 'let y = 2', ['CR', 'LS', 'PS']],
  ];
  for (const [f, line, next, at] of unknown) {
    for (const [k, t] of Object.entries(breaks)) {
      const a = code(f, line + t + next);
      if (at.includes(k)) assert.equal(a, undefined, `${f} ${k}`);
      else assert.deepEqual(a, code(f, line + t + next.replace(/\d/, '9')), `${f} ${k}`);
    }
    assert.notDeepEqual(code(f, `${line}\r\n${next}`), code(f, `${line}\r\n${next.replace(/\d/, '9')}`), `${f} CRLF`);
    // a break on a line before it or after it is none of the comment's
    assert.notEqual(code(f, `${line}\n${next}\r${next}`), undefined, `${f} later`);
    assert.notEqual(code(f, `${next}\r${next}\n${line}\n`), undefined, `${f} earlier`);
  }
  // a YAML block scalar's header comment so, the line its \r ends code to CPython (a lone \r is no blank), and C's backslash before a \r goes on to the next line, a second \r not (each kept: gcc's -Wcomment warns about it, §123)
  assert.equal(code('a.yaml', 'a: |  # c\u2028x\n  b\n'), undefined);
  assert.equal(code('a.yaml', 'a: |  # c\rx\n  b\n'), undefined);
  assert.deepEqual(code('a.yaml', 'a: |  # c\r\n  b\n'), ['a: |', '  b', '']);
  assert.deepEqual(code('a.py', 'x = 1 # c\ry = 2\n'), ['x=1\ry=2', '']);
  assert.deepEqual(code('a.py', 'x = 1 # c\r\ny = 2\r\n'), ['x=1', 'y=2', '']);
  assert.equal(marked('a.c', 'int x; // c \\\rint y = 2;'), 'int x; ⟪// c \\\rint y = 2;⟫');
  assert.equal(marked('a.c', 'int x; // c \\\r\rint y = 2;'), 'int x; ⟪// c \\\r⟫\rint y = 2;');
  assert.equal(marked('a.c', 'int x; // c \\\r\nint y = 2;'), 'int x; ⟪// c \\\r\nint y = 2;⟫');
  assert.equal(marked('a.c', 'int x; // c \\\r\\\rint y = 2;\nint z;'), 'int x; ⟪// c \\\r\\\rint y = 2;⟫\nint z;');
  assert.deepEqual(code('Makefile', '# c \\\r\ny = 2'), ['', '']);
  // SCSS and LESS apart: each line's // comment to its own end, a /* */ comment, a /*! licence kept, not a /*! inside a comment (CSS's too)
  assert.deepEqual(code('a.scss', '$a: 1; // a\n$b: 2; // b\n'), ['$a: 1;', '$b: 2;', '']);
  assert.deepEqual(code('a.less', '@a: 1; // a\n@b: 2; // b\n'), ['@a: 1;', '@b: 2;', '']);
  assert.deepEqual(code('a.less', '/*! keep */\n@x: 1; /* c */ @y: 2;\n'), ['/*! keep */', '@x: 1; @y: 2;', '']);
  for (const f of ['a.css', 'a.scss', 'a.less']) assert.deepEqual(code(f, 'a { b: 1; } /* a /*! b */'), ['a { b: 1; }'], f);
});

test('comments: a comment that a reader of its language rejects leaves the file unknown (§122)', () => {
  // [file, a text whose comment holds @ (each place one), what a reader rejects there, what each reads]: U+FFFD stands for a byte that is no UTF-8
  const rows: [string, string, string[], string[]][] = [
    // CPython rejects a NUL, python a.py a byte that is no UTF-8
    ['a.py', 'x = 1 # a@b\ny = 2\n', ['\0', '\uFFFD'], ['\x01', '\x7F', '\u202E', '\uFEFF', '\x1A']],
    // gc and gofmt: a NUL, a BOM, a byte that is no UTF-8
    ['a.go', 'package p\n// a@b\nvar x = 1 /* c@d */\n', ['\0', '\uFEFF', '\uFFFD'], ['\x01', '\u202E', '\x1A']],
    // rustc: a bidi control, a byte that is no UTF-8 (a \r in a doc comment: below)
    ['a.rs', '// a@b\nfn f() {} /* c@d */\n', ['\u202A', '\u202E', '\u2066', '\u2069', '\uFFFD'], ['\0', '\x01', '\r', '\u200E', '\u200F', '\u061C', '\u2028']],
    ['a.mbt', 'let x = 1 // a@b\n', ['\uFFFD'], ['\0', '\x01', '\u202E']],
    ['a.ml', 'let x = 1 (* a@b *)\n', [], ['\0', '\x01', '\uFFFD', '\u202E']],
    // dart-sass rejects a U+FFFD; postcss, lightningcss and less read it
    ['a.css', 'a { b: 1; } /* a@b */\n', ['\uFFFD'], ['\0', '\x01']],
    ['a.scss', '$a: 1; // a@b\n$b: 2; /* c@d */\n', ['\uFFFD'], ['\0', '\x01']],
    ['a.less', '@a: 1; // a@b\n@b: 2; /* c@d */\n', [], ['\0', '\x01', '\uFFFD']],
    ['a.html', '<p>a</p> <!-- a@b -->\n', [], ['\0', '\x01', '\uFFFD', '\uFFFF']],
    // xmllint and expat: a control but a tab or a break, U+FFFE, U+FFFF, a byte that is no UTF-8
    ['a.xml', '<a>b</a> <!-- a@b -->\n', ['\0', '\x01', '\x08', '\x0B', '\x0C', '\x0E', '\x1F', '\uFFFE', '\uFFFF', '\uFFFD'], ['\t', '\x7F', '\x80', '\u202E']],
    ['a.svg', '<svg/> <!-- a@b -->\n', ['\x01', '\uFFFE'], ['\t', '\x7F']],
    // libyaml (PyYAML, Psych) and go-yaml: what YAML does not print, a byte that is no UTF-8; in a block scalar's header comment too
    ['a.yaml', 'a: 1 # a@b\nc: |  # c@d\n  x\n', ['\0', '\x01', '\x08', '\x0B', '\x0C', '\x0E', '\x1F', '\x7F', '\x80', '\x84', '\x86', '\x9F', '\uFFFE', '\uFFFF', '\uFFFD'], ['\t', '\xA0', '\u202E', '\uFEFF', '\u{1F600}']],
    // tomllib and cargo: a control but a tab, a byte that is no UTF-8
    ['a.toml', 'a = 1 # a@b\n', ['\0', '\x01', '\x08', '\x0B', '\x0C', '\x0E', '\x1F', '\x7F', '\uFFFD'], ['\t', '\x80', '\x85', '\u202E']],
    // bash: a NUL on the first line (here: in any comment, in a $(...) too)
    ['a.sh', 'x=$(echo 1 # a@b\n)\n# c@d\n', ['\0'], ['\x01', '\uFFFD']],
    // PostgreSQL: a NUL; its server a byte that is no UTF-8
    ['a.sql', 'select 1; -- a@b\nselect 2; /* c@d */\n', ['\0', '\uFFFD'], ['\x01', '\u202E']],
    ['a.java', 'class A { // a@b\n  int x; /* c@d */ }\n', ['\uFFFD'], ['\0', '\x01', '\u202E']],
    ['a.kt', 'val x = 1 // a@b\nval y = 2 /* c@d */\n', [], ['\0', '\x1A', '\uFFFD', '\u202E']],
    // scalac ends the file at U+001A; 2.13's rejects a bidi control and a byte that is no UTF-8
    ['a.scala', 'val x = 1 // a@b\nval y = 2 /* c@d */\n', ['\x1A', '\u202A', '\u202E', '\u2066', '\u2069', '\uFFFD'], ['\0', '\x01', '\u200E']],
    ['a.swift', 'let x = 1 // a@b\nlet y = 2 /* c@d */\n', ['\uFFFD'], ['\0', '\x01', '\u202E']],
    ['a.cs', 'x = 1; // a@b\ny = 2; /* c@d */\n', [], ['\0', '\x01', '\uFFFD', '\u202E']],
    ['a.R', 'x <- 1 # a@b\n', [], ['\0', '\x01', '\uFFFD', '\u202E']],
    ['a.rb', 'x = 1 # a@b\n=begin\nc@d\n=end\n', [], ['\0', '\x01', '\uFFFD', '\u202E']],
    ['a.c', 'int x; // a@b\nint y; /* c@d */\n', [], ['\0', '\x01', '\uFFFD', '\u202E']],
    ['Makefile', 'X = 1\n# a@b\n', ['\0'], ['\x01', '\uFFFD']],
    ['Dockerfile', 'FROM a\n# a@b\nRUN x\n', [], ['\0', '\x01', '\uFFFD']],
    // configparser's read() and python-dotenv: a byte that is no UTF-8
    ['a.ini', '[s]\n# a@b\n; c@d\n', ['\uFFFD'], ['\0', '\x01']],
    ['.env', 'A=1 # a@b\n# c@d\n', ['\uFFFD'], ['\0', '\x01']],
    ['a.ts', 'let x = 1; // a@b\nx = 2; /* c@d */\n', [], ['\0', '\x01', '\uFFFD', '\u202E']],
  ];
  for (const [f, text, bad, good] of rows) {
    const at = [...text.matchAll(/@/g)].map((m) => m.index);
    assert.notEqual(code(f, text.replaceAll('@', '')), undefined, f);
    for (const i of at) {
      const t = (c: string) => text.slice(0, i).replaceAll('@', '') + c + text.slice(i + 1).replaceAll('@', '');
      for (const c of bad) assert.equal(code(f, t(c)), undefined, `${f} ${JSON.stringify(c)} at ${i}`);
      for (const c of good) assert.notEqual(code(f, t(c)), undefined, `${f} ${JSON.stringify(c)} at ${i}`);
    }
  }
  // what is no comment is code: a change there counts all the same
  assert.notEqual(code('a.go', 'package p\nvar x = "\0"\n'), undefined);
  assert.notEqual(code('a.toml', 'a = "\x01" # b\n'), undefined);
  // rustc: a \r no \n follows in a doc comment (///, //!, /**, /*!, a comment nested in one), not in ////, /***, an empty /**/ or a plain one
  for (const t of ['/// a\rb\n', '//! a\r \n', '///\r/\n', '/** a\rb */', '/*! a\r */', '/** a /* b\r */ c */']) assert.equal(code('a.rs', `${t}\nfn g() {}\n`), undefined, JSON.stringify(t));
  assert.equal(code('a.rs', 'fn f() {}\n/// a\r'), undefined);
  for (const t of ['//// a\rb\n', '/*** a\rb */', '/**/\r\n', '/* /// a\r */', '// a\rb\n', '/// a\r\n', '/** a\r\nb */', '/// a\n\r\n']) assert.notEqual(code('a.rs', `${t}\nfn g() {}\n`), undefined, JSON.stringify(t));
  // javac: a \u that an even run of backslashes is before, without four hex digits (one or more u: \uuuu0041 is A)
  for (const t of ['// C:\\users', '/* \\u12 */', '/* \\uu12 */', '// \\u004g', '// C:\\\\\\users', '/** C:\\util */']) assert.equal(code('a.java', `class A {\n  ${t}\n}\n`), undefined, t);
  assert.equal(code('a.java', 'class A {}\n// \\u'), undefined);
  for (const t of ['// C:\\\\users', '/* \\uuuu0041 */', '// \\u0041', '// \\U0041']) assert.notEqual(code('a.java', `class A {\n  ${t}\n}\n`), undefined, t);
  // XML: a -- in a comment, a - before its --> (an empty comment, a lone -, a leading - it reads)
  for (const t of ['<!-- a -- b -->', '<!-- a --->', '<!-- a --!> -->']) assert.equal(code('a.xml', `<a/>\n${t}\n`), undefined, t);
  for (const t of ['<!---->', '<!-- - -->', '<!---a -->', '<!-->x-->', '<!--->x-->']) assert.notEqual(code('a.xml', `<a/>\n${t}\n`), undefined, t);
  // HTML: a browser (Chromium) ends a comment at --> or --!>, and <!--> and <!---> are whole ones; XML's goes on to a -->
  assert.deepEqual(code('a.html', '<p>a</p><!-- c --!><p>b</p> -->'), ['<p>a</p> <p>b</p> -->']);
  assert.deepEqual(code('a.html', '<p>a</p><!--><p>b</p> -->'), ['<p>a</p> <p>b</p> -->']);
  assert.deepEqual(code('a.html', '<p>a</p><!---><p>b</p> -->'), ['<p>a</p> <p>b</p> -->']);
  assert.deepEqual(code('a.html', '<p>a</p><!----><p>b</p>'), ['<p>a</p> <p>b</p>']);
  assert.deepEqual(code('a.html', '<p>a</p><!-- c ---><p>b</p>'), ['<p>a</p> <p>b</p>']);
  assert.deepEqual(code('a.html', '<p>a</p><!-- c --! ><p>b</p> -->'), ['<p>a</p>']);
  assert.deepEqual(code('a.html', '<p>a</p><!-- c -!><p>b</p> -->'), ['<p>a</p>']);
  assert.deepEqual(code('a.html', '<!--[if IE]><p>old</p><![endif]--><p>b</p>'), ['<!--[if IE]><p>old</p><![endif]--><p>b</p>']);
  assert.equal(code('a.html', '<p>a</p><!-- c'), undefined);
  assert.deepEqual(code('a.xml', '<p>a</p><!--><p>b</p> -->'), ['<p>a</p>']);
  // a quote in a block comment opens no string (but in OCaml's): the comment ends at its first close
  assert.deepEqual(code('a.c', 'int x; /* "*/ int y; /* " */\n'), ['int x;int y;', '']);
});

test('comments: a C or C++ comment that gcc or clang warns about is code, and where they or their modes read it apart the file is unknown (§123)', () => {
  // whether each comment is kept whole (one that clang's -Wdocumentation reads is in parts, back to back: §124, §125)
  const kept = (f: string, t: string) => {
    const r = lexOf(f, t);
    if (!r) return undefined;
    const whole: boolean[] = [];
    r.comments.forEach(([a], i) => {
      if (i > 0 && r.comments[i - 1][1] === a) whole[whole.length - 1] &&= r.kept[i];
      else whole.push(r.kept[i]);
    });
    return whole;
  };
  for (const f of ['a.c', 'a.h', 'a.cc', 'a.hpp']) {
    const text = 'int x; // a@b\nint y; /* c@d */\n';
    const at = [...text.matchAll(/@/g)].map((m) => m.index);
    for (const i of at) {
      const t = (c: string) => text.slice(0, i).replaceAll('@', '') + c + text.slice(i + 1).replaceAll('@', '');
      // gcc's -Wbidi-chars (an unpaired control by default, any control or mark with =any); a U+FFFD, a byte that is no UTF-8 (clang's -Winvalid-utf8)
      for (const c of ['\u202A', '\u202B', '\u202C', '\u202D', '\u202E', '\u2066', '\u2067', '\u2068', '\u2069', '\u200E', '\u200F', '\u202E\u202C', '\u2067\u2069', '\uFFFD']) assert.deepEqual(kept(f, t(c)), i === at[0] ? [true, false] : [false, true], `${f} ${JSON.stringify(c)} at ${i}`);
      // an ALM, a zero width space, a BOM, a NUL, a control, a \u202E as its letters: none warns
      for (const c of ['\u061C', '\u200B', '\uFEFF', '\0', '\x01', '\\u202E', '/', '*', '?', '\\']) assert.deepEqual(kept(f, t(c)), [false, false], `${f} ${JSON.stringify(c)} at ${i}`);
    }
    // -Wcomment: a /* in a block comment (clang's by default, gcc's in -Wall), not its /*/ before the close, nor one in a // comment
    for (const t of ['/* a /* b */', '/*/**/', '/* a /**/', '/* a\n/* b */']) assert.deepEqual(kept(f, `int x; ${t}\n`), [true], t);
    for (const t of ['/* a /*/', '/*/ a */', '/**/', '/***/', '/* a / * b */', '// a /* b', '// a */ b']) assert.deepEqual(kept(f, `int x; ${t}\n`), [false], t);
    // a // comment over a backslash's line break (gcc's -Wcomment in -Wall; clang's -Wbackslash-newline-escape where blanks come between)
    for (const t of ['// a \\\n b', '// a \\ \n b', '// a \\\t\n b', '// a \\\f\n b', '// a \\\v\n b', '// a \\\r\n b', '// a \\\r b', '// a \\\n']) assert.deepEqual(kept(f, `int x; ${t}\nint y;\n`), [true], JSON.stringify(t));
    for (const t of ['// a \\ b', '/* a \\\n b */', '/* a \\ \n b */']) assert.deepEqual(kept(f, `int x; ${t}\nint y;\n`), [false], JSON.stringify(t));
    assert.deepEqual(kept(f, 'int x; // a \\'), [false]);
    // gcc and clang go on over blanks between the backslash and the break: the next line is the comment's, its /* opens none
    assert.equal(marked(f, 'int x; // a \\ \n/* b\nint y;\n// */\n'), 'int x; ⟪// a \\ \n/* b⟫\nint y;\n‹// */›\n');
    assert.equal(marked(f, 'int x; // a \\\t\r\n/* b\r\nint y;\r\n// */\r\n'), 'int x; ⟪// a \\\t\r\n/* b\r⟫\nint y;\r\n‹// */\r›\n');
    // a fallthrough comment is kept as it was
    assert.deepEqual(kept(f, 'case 1: x++; // fall through\ncase 2:\n'), [true]);
  }
  // unknown: a trigraph ??/ or ??' (a backslash and a ^ to ISO C and C++14, none to GNU C and C++17), wherever it is
  for (const t of ['int x; // a ??/\nint y;\n', 'int x; /* a *??/\n/ int y; /* b */\n', 'int x; // a ??/ b\n', 'int x = 1; /* a??\' */\n', 'const char *s = "??/"; // "\n', "char c = '??''; /* ' */ int y; // '\n", 'x ??/\n= 1;\n']) assert.equal(code('a.c', t), undefined, JSON.stringify(t));
  assert.equal(code('a.cc', 'int x; // a ??/\nint y;\n'), undefined);
  for (const t of ['int x; // a ??= ??( ??) ??! ??< ??> ??-\n', 'int x; // a ?? /\n', "int x; // a ?' ?/\n"]) assert.notEqual(code('a.c', t), undefined, JSON.stringify(t));
  // unknown: a NUL between a backslash and a break (gcc splices the lines, clang not)
  for (const t of ['int x; // a \\\0\nint y;\n', 'int x; // a \\ \0 \r\nint y;\n', 'int x; /* a *\\\0\n/ int y; /* b */\n']) assert.equal(code('a.c', t), undefined, JSON.stringify(t));
  for (const t of ['int x; // a \\\0 b\nint y;\n', 'int x; // a \0\nint y;\n']) assert.notEqual(code('a.c', t), undefined, JSON.stringify(t));
  // unknown: a / or a * spliced to the / or * of a comment's open or close: gcc and clang read the comment there, where a scan of the text does not
  for (const t of ['int x; /* a *\\\n/ int y = 1; /* b */\n', 'int x; /* a *\\ \r\n/ int y = 1; /* b */\n', 'int x; /* a *\\\r/ int y; /* b */\n', 'int x; /\\\n* a // b */ int y;\n', 'int x; /\\\n/ a\n', 'int x; /\\\n\\\n* a */\n', 'int x; // a /\\\n* b\nint y; // */\n', 'int x; /\\ \n* a // b */ int y;\n', 'int x; /\\\r* a */ int y;\n', 'int x; /* a *\\\n\\\n/ int y; /* b */\n']) assert.equal(code('a.c', t), undefined, JSON.stringify(t));
  for (const t of ['int x; / \\\n* 2;\n', 'int x = 2 *\\\n* p;\n', 'int x; /* a * \\\n/ b */\n', 'int x; /* a \\\n */\n']) assert.notEqual(code('a.c', t), undefined, JSON.stringify(t));
  // what is no comment is code all the same: a bidi control in a string
  assert.deepEqual(code('a.c', 'const char *s = "\u202E";\n'), ['const char*s="\u202E";', '']);
});
test("comments: what clang's -Wdocumentation reads in a C or C++ doc comment is code, its prose not (§124)", () => {
  for (const f of ['a.c', 'a.h', 'a.cc', 'a.hpp', 'a.cu']) {
    // a command, its arguments, an HTML tag, and the first char of a block command's paragraph (empty, it warns); a
    // verbatim block's text, an entity (no warning), the rest of a paragraph: prose. And each comment's // or /*
    assert.equal(
      marked(f, '/// \\brief Hi <b>x</b> &amp;\n/// \\param[in] x the \\c val\n/// \\code\n/// y\n/// \\endcode\nint f(int x);\n'),
      '⟪///⟫‹ ›⟪\\brief⟫‹ ›⟪H⟫‹i ›⟪<b>⟫‹x›⟪</b>⟫‹ &amp;›\n⟪///⟫‹ ›⟪\\param[in]⟫‹ ›⟪x⟫‹ ›⟪t⟫‹he ›⟪\\c⟫‹ ›⟪val⟫\n⟪///⟫‹ ›⟪\\code⟫\n‹/// y›\n⟪///⟫‹ ›⟪\\endcode⟫\nint f(int x);\n',
      f,
    );
    assert.deepEqual(code(f, '/// \\param x the value\nint f(int x);\n'), ['/// \\param x t', 'int f(int x);', '']);
    // so a change to the prose is none to the code; one to a parameter's name (\param y: no such parameter) is
    for (const t of ['/// \\param x the number\nint f(int x);\n', '/// \\param x   the value\nint f(int x);\n', '/// \\param x the  value.\nint f(int x);\n'])
      assert.deepEqual(code(f, t), ['/// \\param x t', 'int f(int x);', ''], JSON.stringify(t));
    assert.deepEqual(code(f, '/// \\param y the value\nint f(int x);\n'), ['/// \\param y t', 'int f(int x);', '']);
    // //! and /*! too; a block comment's decorations prose
    assert.equal(marked(f, '//! \\param x\nint f(int x);\n'), '⟪//!⟫‹ ›⟪\\param⟫‹ ›⟪x⟫\nint f(int x);\n');
    assert.equal(marked(f, '/*! \\param x */ int f(int x);\n'), '⟪/*!⟫‹ ›⟪\\param⟫‹ ›⟪x⟫‹ */› int f(int x);\n');
    assert.equal(marked(f, '/**\n * \\param a  first\n * \\returns  r\n */\nint f(int a);\n'), '⟪/**⟫‹\n * ›⟪\\param⟫‹ ›⟪a⟫‹  ›⟪f⟫‹irst\n * ›⟪\\returns⟫‹  ›⟪r⟫‹\n */›\nint f(int a);\n');
    // a paragraph that a blank line ends empty: no first char; one that goes on in the next line: its first char there
    assert.equal(marked(f, '/// \\param x\n///\n/// text\nint f(int x);\n'), '⟪///⟫‹ ›⟪\\param⟫‹ ›⟪x⟫\n‹///›\n‹/// text›\nint f(int x);\n');
    assert.equal(marked(f, '/// \\param x\n/// text\nint f(int x);\n'), '⟪///⟫‹ ›⟪\\param⟫‹ ›⟪x⟫\n⟪///⟫‹ ›⟪t⟫‹ext›\nint f(int x);\n');
    // a paragraph that starts with a command on a later line: a char on that line, the decoration before it (a blank
    // line put between empties the paragraph)
    assert.equal(marked(f, '/**\n * \\brief\n * \\c x\n */\nint f();\n'), '⟪/**⟫‹\n * ›⟪\\brief⟫‹\n ›⟪*⟫‹ ›⟪\\c⟫‹ ›⟪x⟫‹\n */›\nint f();\n');
    // an entity that is a blank (&#32;) is none, one that is not is the first char whole
    assert.equal(marked(f, '/// \\param x &#32;\n/// \\param y &amp;\nint f(int x, int y);\n'), '⟪///⟫‹ ›⟪\\param⟫‹ ›⟪x⟫‹ &#32;›\n⟪///⟫‹ ›⟪\\param⟫‹ ›⟪y⟫‹ ›⟪&amp;⟫\nint f(int x, int y);\n');
    // an attribute of a tag; a verbatim line's text (\fn: clang checks the kind of the declaration, not the text)
    assert.equal(marked(f, '/// <a href="u">t</a>\nint f();\n'), '⟪///⟫‹ ›⟪<a href="u">⟫‹t›⟪</a>⟫\nint f();\n');
    assert.equal(marked(f, '/// \\fn void g()\n/// \\param x\nint f(int x);\n'), '⟪///⟫‹ ›⟪\\fn⟫‹ void g()›\n⟪///⟫‹ ›⟪\\param⟫‹ ›⟪x⟫\nint f(int x);\n');
    assert.equal(marked(f, '/// \\verbatim \\param x\n/// \\endverbatim\nint f(int x);\n'), '⟪///⟫‹ ›⟪\\verbatim⟫‹ \\param x›\n⟪///⟫‹ ›⟪\\endverbatim⟫\nint f(int x);\n');
    // no command in a quoted string of one line, nor an escape; a tag that is no tag (<em with no >) is one to clang
    assert.equal(marked(f, '/// "\\param q" \\\\ \\@ x\nint f();\n'), '‹/// "\\param q" \\\\ \\@ x›\nint f();\n');
    assert.equal(marked(f, '/// <em\nint f();\n'), '⟪///⟫‹ ›⟪<em⟫\nint f();\n');
    // a name one edit from one command is that command (\Param: \param); from two (\parm: \param, \par), unknown
    // (-Wdocumentation-unknown-command), and inline: the paragraph's first content, its line's char before it
    assert.equal(marked(f, '/// \\Param a\n/// \\parm b c\nint f(int a);\n'), '⟪///⟫‹ ›⟪\\Param⟫‹ ›⟪a⟫\n⟪///⟫‹ ›⟪\\parm⟫‹ b c›\nint f(int a);\n');
    // no doc comment: //, /*; but with -fparse-all-comments clang reads them too (§125), and their third character
    // makes them a doc comment or not (a third / uncomments a line of one)
    assert.equal(marked(f, '// \\param x\nint f(int x);\n'), '⟪// \\param⟫‹ ›⟪x⟫\nint f(int x);\n');
    assert.equal(marked(f, '/* \\param x */\nint f(int x);\n'), '⟪/* \\param⟫‹ ›⟪x⟫‹ */›\nint f(int x);\n');
    // a group that clang attaches to no declaration: before a #, a ;, a doc comment, or the end
    for (const t of ['/** \\param x */\n#define X 1\nint f(int x);\n', '/// \\param x\n# define A 1\nint f(int x);\n', '/// \\param x\n;\n', '/// \\param x\n'])
      assert.equal(marked(f, t)?.replace(/[‹›]/g, ''), t, JSON.stringify(t));
    // (one before a doc comment that a blank line parts from it: that one's opening; whole, as clang with
    // -fparse-all-comments merges what is before it but for the blank line, §125)
    assert.equal(marked(f, '/// \\param x\n\n/// text\nint f(int x);\n'), '‹/// \\param x›\n\n⟪/// text⟫\nint f(int x);\n');
    // an ordinary comment between: none, unless it holds a ;{}#@ (clang's attachment stops there): those are code; and
    // its opening (with -fparse-all-comments it is the group the declaration takes, §125)
    assert.equal(marked(f, '/// \\param x\n/// t\nint /* a */ f(int x);\n'), '⟪///⟫‹ ›⟪\\param⟫‹ ›⟪x⟫\n⟪///⟫‹ ›⟪t⟫\nint ⟪/* ⟫‹a */› f(int x);\n');
    assert.equal(marked(f, '/// \\param x\nint /* a;b */ f(int x); // c;d\n'), '⟪///⟫‹ ›⟪\\param⟫‹ ›⟪x⟫\nint ⟪/* ⟫‹a›⟪;⟫‹b */› f(int x); ‹// c;d›\n');
    // a trailing comment's < (a < put after another's /// joins them); the next group's ///, and //< and /*< (clang
    // warns: not a trailing comment)
    assert.equal(marked(f, 'int v; ///< \\brief\n       ///< more\n'), 'int v; ⟪///<⟫‹ ›⟪\\brief⟫\n       ⟪///<⟫‹ ›⟪m⟫‹ore›\n');
    assert.equal(marked(f, 'int v; ///< \\brief\n/// text\nint w;\n'), 'int v; ⟪///<⟫‹ ›⟪\\brief⟫\n⟪///⟫‹ text›\nint w;\n');
    assert.equal(marked(f, '//< x\n/*< y */ int z;\n'), '⟪//<⟫‹ x›\n⟪/*<⟫‹ y */› int z;\n');
    // two block comments with a blank between are one group to clang, its */ the end of a paragraph
    assert.equal(marked(f, '/** \\param x */ /** y */ int f(int x);\n'), '⟪/**⟫‹ ›⟪\\param⟫‹ ›⟪x⟫‹ */› ‹/** y */› int f(int x);\n');
    // \r\n
    assert.equal(marked(f, '/// \\param x\r\n/// t\r\nint f(int x);\r\n'), '⟪///⟫‹ ›⟪\\param⟫‹ ›⟪x⟫‹\r›\n⟪///⟫‹ ›⟪t⟫‹\r›\nint f(int x);\r\n');
    // a comment kept whole (§123: a fallthrough, a bidi control) is so still
    assert.equal(marked(f, '/// fall through \\param x\nint f(int x);\n'), '⟪/// fall through \\param x⟫\nint f(int x);\n');
    assert.equal(marked(f, '/// \\param x \u202E\u202C\nint f(int x);\n'), '⟪/// \\param x \u202E\u202C⟫\nint f(int x);\n');
  }
  // other languages read none of it
  for (const [f, d] of [['a.js', 'function f(x) {}'], ['a.ts', 'function f(x: number) {}'], ['a.java', 'class A { int f(int x) { return x; } }'], ['a.rs', 'fn f(x: i32) {}'], ['a.cs', 'class A { int f(int x) => x; }'], ['a.go', 'func f(x int) {}']])
    assert.deepEqual(lexOf(f, `/** \\param x @param y */\n${d}\n`)?.kept, [false], f);
});

test("comments: clang's -Wdocumentation reading at its edges: commands, typos, arguments, tags, references, verbatim, groups (§124)", () => {
  // (a.cc: each tells apart a reading that is one step off: a command one edit from two is no typo, \A and \Z are letters,
  // a reference is a blank or not, a hex one ends at a g, a trailing comment's line starts at a lone \r too, a * a
  // backslash carries a // comment on to is text, no decoration)
  const cases: [string, string, string | undefined][] = [
    ['a.cc', '/** <img s\'\' a*/i', '⟪/**⟫‹ ›⟪<img s\'\' a⟫‹*/›i'],
    ['a.cc', '/**\\paam"\n"*/i', '⟪/**\\paam"\n"⟫‹*/›i'],
    ['a.cc', '/**@pam\\f}\\":*/*', '⟪/**@pam\\f}\\"⟫‹:*/›*'],
    ['a.cc', '/*!\\aram &\v\n\t\r&*/t', '⟪/*!\\aram⟫‹ ›⟪&⟫‹\v\n\t\r&*/›t'],
    ['a.cc', '/** <b />*/i', '⟪/**⟫‹ ›⟪<b />⟫‹*/›i'],
    ['a.cc', '/**\\resul\r\\a\f*/i', '⟪/**\\resul⟫‹\r›⟪\\a⟫‹\f›⟪*⟫‹/›i'],
    ['a.cc', 't/*/*//*!<\\f$\\f$*/', 't⟪/*/*⟫‹/›⟪/*!<\\f$\\f$*/⟫'],
    ['a.cc', '//!\\exceptio\r//!&#xD;\ri', '⟪//!\\exceptio⟫\r‹//!&#xD;›\ri'],
    ['a.cc', '/**\\e\n **/i', '⟪/**\\e⟫‹\n **/›i'],
    ['a.cc', '///\t</em&\ni', '⟪///⟫‹\t›⟪</em⟫‹&›\ni'],
    ['a.cc', '/**\\enu}<b*/@', '⟪/**\\enu⟫‹}<b*/›@'],
    ['a.cc', '""/**/ ///<<b', '«""»⟪/**⟫‹/› ‹///<<b›'],
    ['a.cc', '/**/\n@', '‹/**/›\n@'],
    ['a.cc', '//!\\retva\\\\ >\nx', '⟪//!\\retva\\\\⟫‹ ›⟪>⟫\nx'],
    ['a.cc', '/**\\templatefiel\n<b*/@', '⟪/**\\templatefiel⟫‹\n›⟪<b*⟫‹/›@'],
    ['a.cc', '/// \\code &amp;\n/// \\retval &#x20;\n/// \\\\\n\nint v0;\n', '⟪///⟫‹ ›⟪\\code⟫‹ &amp;›\n‹/// \\retval &#x20;›\n⟪/// \\\\\n⟫\nint v0;\n'],
    ['a.cc', 'i/**<b*/', 'i‹/**<b*/›'],
    ['a.cc', '////<a h\'\rx', '⟪///⟫‹/›⟪<a h\'⟫\rx'],
    ['a.cc', '///\\a\n\r/**/x', '⟪///\\a⟫\n\r‹/**/›x'],
    ['a.cc', '/**\\f$a\\f$*/i', '⟪/**\\f$⟫‹a›⟪\\f$⟫‹*/›i'],
    ['a.cc', '/**\\xrefite a bc*/v', '⟪/**\\xrefite⟫‹ ›⟪a⟫‹ ›⟪bc⟫‹*/›v'],
    ['a.cc', '///\\resul\n///\\::\r""', '⟪///\\resul⟫\n⟪///\\::⟫\r«""»'],
    ['a.cc', '/**\\do\r\\t*/x', '⟪/**\\do⟫‹\r\\t*/›x'],
    ['a.cc', '///\\par&#x;\ni', '⟪///\\par&⟫‹#x;›\ni'],
    ['a.cc', 'v/**<\\pam\r\nz*/', 'v⟪/**<\\pam⟫‹\r\n›⟪z⟫‹*/›'],
    ['a.cc', '/*!<*/\nx///<\\c', '‹/*!<*/›\nx⟪///<\\c⟫'],
    ['a.cc', '//!$<a h""\\p \ni', '⟪//!⟫‹$›⟪<a h""\\p⟫‹ ›\ni'],
    ['a.cc', '\n""/* *////<\\aram&#11;\\n', '\n«""»⟪/* *⟫‹/›⟪///<\\aram⟫‹&#11;›⟪\\n⟫'],
    ['a.cc', '//!<\t!&#11;\\.\t\r\n\r\n// #\r\n#define X 1 //!<\\li "unterminated\t<b ==\\note  \\1 {', '‹//!<\t!&#11;\\.\t\r›\n\r\n‹// #\r›\n#define X 1 ‹//!<\\li "unterminated\t<b ==\\note  \\1 {›'],
    ['a.cc', '///\\n/\nv', '⟪///\\n⟫‹/›\nv'],
    ['a.cc', '/**//*!\\paam[\n </\r**/e', '‹/**/›⟪/*!\\paam[⟫‹\n ›⟪<⟫‹/\r**/›e'],
    ['a.cc', '/**<\\retval\v<a "x">\n\r*\f\f\n\r*\\tparam\t\\f}   \v \n */\nint k(int x) { return x; } /// \\pram\n///"\\param q"\\\\ \n/* ; \n\v//\v\\fn \\anchor\f//\n\n**/\n/* @ */\nstruct S { int m; };\n', '‹/**<\\retval\v<a "x">\n\r*\f\f\n\r*\\tparam\t\\f}   \v \n */›\nint k(int x) { return x; } ⟪///⟫‹ ›⟪\\pram⟫\n⟪///"\\param q"\\\\ \n/* ; ⟫\n\v⟪//\v\\fn⟫‹ \\anchor\f//›\n\n**/\n⟪/* @⟫‹ */›\nstruct S { int m; };\n'],
    ['a.cc', ';/*!<@\n*/', ';‹/*!<@\n*/›'],
    ['a.cc', '//!\t<\\t\rx', '⟪//!⟫‹\t<›⟪\\t⟫\rx'],
    ['a.cc', '/** <b >*/i', '⟪/**⟫‹ ›⟪<b >⟫‹*/›i'],
    ['a.cc', '/*!f<a h =*/i', '⟪/*!⟫‹f›⟪<a h =⟫‹*/›i'],
    ['a.cc', '/**\\pam\n\\c\r*/*', '⟪/**\\pam⟫‹\n›⟪\\c⟫‹\r*/›*'],
    ['a.cc', '/**&#1114112;*/i', '‹/**&#1114112;*/›i'],
    ['a.cc', '/! </td> \\todo\n//! *\\\\\n/! &#x20;\nint w20; ///< \\param q ///< <b>\n', '/! </td> \\todo\n⟪//! *\\\\\n/! &#x20;⟫\nint w20; ⟪///<⟫‹ ›⟪\\param⟫‹ ›⟪q⟫‹ ›⟪/⟫‹//< ›⟪<b>⟫\n'],
    ['a.cc', 'f(); /*** <a href=u>\\throws  \n   text\v\r */\r\n/*!< /*\\docbookonly\f\r\n * <a href="u">\n\r\r\n * <a href=\'x-  text"a" \n<B>\n\r */\r\n// #\r\nint f(int x);\r\n//\t\\f\f\\fn&#9;\r\r//\\\\\f\\endcode \\class\r\r////  &#13; \\1  \\px  \r\n\t\r\n#define X 1//!<\t\\\\\f', 'f(); ‹/*** <a href=u>\\throws  \n   text\v\r */›\r\n⟪/*!< /*\\docbookonly\f\r\n * <a href="u">\n\r\r\n * <a href=\'x-  text"a" \n<B>\n\r */⟫\r\n⟪// ⟫‹#\r›\nint f(int x);\r\n‹//\t\\f\f\\fn&#9;›\r\r⟪//\\⟫‹\\\f\\endcode \\class›\r\r⟪///⟫‹/  &#13; \\1  \\px  \r›\n\t\r\n#define X 1‹//!<\t\\\\\f›'],
    ['a.cc', '@//!<a', '@‹//!<a›'],
    ['a.cc', '//!\\fn[\ni', '⟪//!\\fn⟫‹[›\ni'],
    ['a.cc', '////<b/ \rx', '⟪///⟫‹/›⟪<b⟫‹/ ›\rx'],
    ['a.cc', '/**\\li\n\na*/i', '⟪/**\\li⟫‹\n\na*/›i'],
    ['a.cc', '///\\f{\n///\\P\ni', '⟪///\\f{⟫\n‹///\\P›\ni'],
    ['a.cc', '///\\sa g\\pam\ne', '⟪///\\sa⟫‹ ›⟪g\\pam⟫\ne'],
    ['a.cc', '/** <a h"\\" */*', '⟪/**⟫‹ ›⟪<a h"\\" ⟫‹*/›*'],
    ['a.cc', '/**\\f{*//** */*', '⟪/**\\f{⟫‹*/›‹/** */›*'],
    ['a.cc', '//!\\pam\r//!\v<b\nv', '⟪//!\\pam⟫\r⟪//!⟫‹\v›⟪<b⟫\nv'],
    ['a.cc', 'i/**<\\noe&#X2;*/', 'i⟪/**<\\noe&#X2;⟫‹*/›'],
    ['a.cc', '{/**<\\noe&#X2;*/', '{‹/**<\\noe&#X2;*/›'],
    ['a.cc', ';/**<\\noe&#X2;*/\nint v;', ';⟪/**<⟫‹\\noe&#X2;*/›\nint v;'],
    ['a.cc', '/*!/<em*/\r\n/**/f', '⟪/*!⟫‹/›⟪<em⟫‹*/›\r\n‹/**/›f'],
    ['a.cc', '/**\\deprecate&*/f', '⟪/**\\deprecate⟫‹&*/›f'],
    ['a.cc', '/*! <img s""/>*/""', '⟪/*!⟫‹ ›⟪<img s""/>⟫‹*/›«""»'],
    ['a.cc', '/*!\\manonl*///!@\ri', '⟪/*!\\manonl⟫‹*/›‹//!@›\ri'],
    ['a.cc', '/**//**\\detail\r \n&*/i', '‹/**/›⟪/**\\detail⟫‹\r \n&*/›i'],
    ['a.cc', '//!\\z\ns', '⟪//!\\z⟫\ns'],
    ['a.cc', '@//!<\\:<a', '@⟪//!<⟫‹\\:›⟪<a⟫'],
    ['a.cc', 'i///<\\p]a', 'i⟪///<\\p]a⟫'],
    ['a.cc', '//! <b/\n@', '⟪//!⟫‹ ›⟪<b⟫‹/›\n@'],
    ['a.cc', '/**\r\\e*/@', '⟪/**⟫‹\r›⟪\\e⟫‹*/›@'],
    ['a.cc', '/**\\e\n**/i', '⟪/**\\e⟫‹\n**/›i'],
    ['a.cc', 'i///<\\p= q', 'i⟪///<\\p=⟫‹ q›'],
    ['a.cc', '///\\aram\rx', '⟪///\\aram⟫\rx'],
    ['a.cc', '//!\\f)/\r""', '⟪//!\\f)⟫‹/›\r«""»'],
    ['a.cc', '///\\b&#9;\rv', '⟪///\\b⟫‹&#9;›\rv'],
    ['a.cc', '//! </em \nf', '⟪//!⟫‹ ›⟪</em ⟫\nf'],
    ['a.cc', '/**\\f[\n**/e', '⟪/**\\f[⟫‹\n**/›e'],
    ['a.cc', '///\\p\r//#\ri', '⟪///\\p⟫\r⟪//#⟫\ri'],
    ['a.cc', 'i///<\\p\n//;', 'i⟪///<\\p⟫\n⟪//;⟫'],
    ['a.cc', '/*!\\fn\n@c*/x', '⟪/*!\\fn⟫‹\n›⟪@c⟫‹*/›x'],
    ['a.cc', '/**\\li&t */i', '⟪/**\\li&⟫‹t */›i'],
    ['a.cc', '/**\'</ em*/i', '⟪/**⟫‹\'›⟪</ em⟫‹*/›i'],
    ['a.cc', '/**\\b&#10;*/x', '⟪/**\\b⟫‹&#10;*/›x'],
    ['a.cc', '#/* *//*!<b*/', '#‹/* */›‹/*!<b*/›'],
    ['a.cc', '///\\paam[\t]\nv', '⟪///\\paam[\t]⟫\nv'],
    ['a.cc', '/*!f<a h "*/i', '⟪/*!⟫‹f›⟪<a h "⟫‹*/›i'],
    ['a.cc', '{//!<\\f\n\n//!<', '{‹//!<\\f›\n\n‹//!<›'],
    ['a.cc', 'i//!<\\f\n\n//!<', 'i⟪//!<\\f⟫\n\n⟪//!<⟫'],
    ['a.cc', '/**/""\n//!<\\d', '‹/**/›«""»\n‹//!<\\d›'],
    ['a.cc', '/*!@@\\fn\r\\s*/v', '⟪/*!⟫‹@@›⟪\\fn⟫‹\r›⟪\\s⟫‹*/›v'],
    ['a.cc', '///\\h\nx//{\r//#', '⟪///\\h⟫\nx⟪//{⟫\r‹//#›'],
    ['a.cc', '/**\\@@""\r\\e"*/f', '⟪/**⟫‹\\@@""\r›⟪\\e"⟫‹*/›f'],
    ['a.cc', '///\\sa\n///\t<a\n""', '⟪///\\sa⟫\n⟪///⟫‹\t›⟪<a⟫\n«""»'],
    ['a.cc', '/**\\p*/\\/* *///#', '⟪/**\\p⟫‹*/›\\⟪/* ⟫‹*/›⟪//#⟫'],
    ['a.cc', '//!\\typede\n//!p\n@', '⟪//!\\typede⟫\n‹//!p›\n@'],
    ['a.cc', '//!\\pam\n//!\\deprecate\n/', '⟪//!\\pam⟫\n⟪//!\\deprecate⟫\n/'],
    ['a.cc', ' \nint v;\n/**/\n# /** a\v&#*/\f */\r', ' \nint v;\n‹/**/›\n# ‹/** a\v&#*/›\f */\r'],
    ['a.cc', '///\t"\\param q""a"  \t&#x1F600;  \n///\t>\\f{ \n\rf();\r\n', '‹///\t"\\param q""a"  \t&#x1F600;  ›\n⟪///⟫‹\t>›⟪\\f{⟫‹ ›\n\rf();\r\n'],
    ['a.cc', '/// \\pue x\nint f();\n', '⟪///⟫‹ ›⟪\\pue⟫‹ x›\nint f();\n'],
    ['a.cc', '/// \\A x\nint f();\n', '⟪///⟫‹ ›⟪\\A⟫‹ x›\nint f();\n'],
    ['a.cc', '/// \\Z x\nint f();\n', '⟪///⟫‹ ›⟪\\Z⟫‹ x›\nint f();\n'],
    ['a.cc', '/// \\tparam [x] Tx y\nint f();\n', '⟪///⟫‹ ›⟪\\tparam⟫‹ ›⟪[x]⟫‹ ›⟪T⟫‹x y›\nint f();\n'],
    ['a.cc', '/* x */ ///< \\brief y\n', '⟪/* ⟫‹x */› ‹///< \\brief y›\n'],
    ['a.cc', '/// \\brief x\nint /* a */;\n', '⟪///⟫‹ ›⟪\\brief⟫‹ ›⟪x⟫\nint ⟪/* ⟫‹a */›;\n'],
    ['a.cc', '///< \\brief x\n', '‹///< \\brief x›\n'],
    ['a.cc', '/// \\brief &a;\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫‹ ›⟪&a;⟫\nint f();\n'],
    ['a.cc', '/// \\brief\n////\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫\n⟪////⟫\nint f();\n'],
    ['a.cc', '/// \\brief\n/*!/ x */\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫\n⟪/*!/⟫‹ x */›\nint f();\n'],
    ['a.cc', '/// \\brief\n/** x */\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫\n⟪/**⟫‹ ›⟪x⟫‹ */›\nint f();\n'],
    ['a.cc', '/// \\brief x\n/**/\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫‹ ›⟪x⟫\n‹/**/›\nint f();\n'],
    ['a.cc', '/// \\brief &#xa;\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫‹ &#xa;›\nint f();\n'],
    ['a.cc', '/// \\brief &#xA;\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫‹ &#xA;›\nint f();\n'],
    ['a.cc', '/// \\brief &#xf;\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫‹ ›⟪&#xf;⟫\nint f();\n'],
    ['a.cc', '/// \\brief &#xF;\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫‹ ›⟪&#xF;⟫\nint f();\n'],
    ['a.cc', '/// \\brief &#xd;\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫‹ &#xd;›\nint f();\n'],
    ['a.cc', '/// \\brief &#9;\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫‹ &#9;›\nint f();\n'],
    ['a.cc', '/// \\brief &#10;\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫‹ &#10;›\nint f();\n'],
    ['a.cc', '/// \\brief &#11;\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫‹ &#11;›\nint f();\n'],
    ['a.cc', '/// \\brief &#12;\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫‹ &#12;›\nint f();\n'],
    ['a.cc', '/// \\brief &#13;\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫‹ &#13;›\nint f();\n'],
    ['a.cc', '/// \\brief &#14;\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫‹ ›⟪&#14;⟫\nint f();\n'],
    ['a.cc', '/// \\brief &#32;\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫‹ &#32;›\nint f();\n'],
    ['a.cc', '/// \\brief &#33;\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫‹ ›⟪&#33;⟫\nint f();\n'],
    ['a.cc', '/// \\brief &#4294967328;\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫‹ &#4294967328;›\nint f();\n'],
    ['a.cc', '/// \\brief "" \\c "\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫‹ ›⟪"⟫‹" ›⟪\\c⟫‹ ›⟪"⟫\nint f();\n'],
    ['a.cc', 'int v;\r///< \\brief x\r', 'int v;\r‹///< \\brief x›\r'],
    ['a.cc', '/// \\pure x\nint f();\n', '⟪///⟫‹ ›⟪\\pure⟫‹ x›\nint f();\n'],
    ['a.cc', '/// \\Param x\nint f(int x);\n', '⟪///⟫‹ ›⟪\\Param⟫‹ ›⟪x⟫\nint f(int x);\n'],
    ['a.cc', '/// \\pram x\nint f(int x);\n', '⟪///⟫‹ ›⟪\\pram⟫‹ ›⟪x⟫\nint f(int x);\n'],
    ['a.cc', '/// \\paramm x\nint f(int x);\n', '⟪///⟫‹ ›⟪\\paramm⟫‹ ›⟪x⟫\nint f(int x);\n'],
    ['a.cc', '/// \\fn int f()\nint f();\n', '⟪///⟫‹ ›⟪\\fn⟫‹ int f()›\nint f();\n'],
    ['a.cc', '/// \\code\n/// x\n/// \\endcode y\nint f();\n', '⟪///⟫‹ ›⟪\\code⟫\n‹/// x›\n⟪///⟫‹ ›⟪\\endcode⟫‹ y›\nint f();\n'],
    ['a.cc', '/// \\brief </b >x\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫‹ ›⟪</b >⟫‹x›\nint f();\n'],
    ['a.cc', '/// \\xrefitem a b c text\nint f();\n', '⟪///⟫‹ ›⟪\\xrefitem⟫‹ ›⟪a⟫‹ ›⟪b⟫‹ ›⟪c⟫‹ ›⟪t⟫‹ext›\nint f();\n'],
    ['a.cc', '/// \\parram x\nint f(int x);\n', '⟪///⟫‹ ›⟪\\parram⟫‹ ›⟪x⟫\nint f(int x);\n'],
    ['a.cc', '/// \\brief &#x2g;\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫‹ ›⟪&⟫‹#x2g;›\nint f();\n'],
    ['a.cc', '/// \\brief &#x2G;\nint f();\n', '⟪///⟫‹ ›⟪\\brief⟫‹ ›⟪&⟫‹#x2G;›\nint f();\n'],
    ['a.cc', '/// \\param x\\\n * \n/// text\nint f(int x);\n', '⟪/// \\param x\\\n * ⟫\n‹/// text›\nint f(int x);\n'],
    ['a.cc', '/** \\brief\n </b> \n */\nint f();\n', '⟪/**⟫‹ ›⟪\\brief⟫‹\n ›⟪</b>⟫‹ \n */›\nint f();\n'],
  ];
  for (const [f, t, m] of cases) assert.equal(marked(f, t), m, JSON.stringify(t));
});

test("comments: clang reads a C or C++ comment both without -fparse-all-comments and with it, and what either reads is code (§125)", () => {
  // [before, after, whether clang -Wdocumentation's diagnostics differ in a reading (D: without the flag, P: with)]; each
  // checked with clang 18, as C and as C++
  const rows: [string, string, boolean][] = [
    // an ordinary comment that P reads: its prose none, a parameter's name one, a block command's paragraph's first char
    ['// \\param x the value\nint f(int x);\n', '// \\param x the number\nint f(int x);\n', false],
    ['// \\param x the value\nint f(int x);\n', '// \\param y the value\nint f(int x);\n', true],
    ['/* \\param x */\nint f(int x);\n', '/* \\param y */\nint f(int x);\n', true],
    ['// \\brief x\nint f();\n', '// \\brief\nint f();\n', true],
    // a third / or a third / taken away: D reads it or stops to
    ['// \\param y\nint f(int x);\n', '/// \\param y\nint f(int x);\n', true],
    ['/// \\param y\n/// \\param x\nint f(int x);\n', '/// \\param y\n// \\param x\nint f(int x);\n', true],
    // a trailing comment and an ordinary one under it in its column: one in P, one more blank or a tab parts them
    ['int x; // a\n       // \\param z\nint f(int x);\n', 'int x; // a\n        // \\param z\nint f(int x);\n', true],
    ['int x; // a\n       // \\param z\nint f(int x);\n', 'int x; // a\n\t// \\param z\nint f(int x);\n', true],
    // a blank line between two ordinary comments, a comment in a declaration, one before its =
    ['/* \\brief */\n// text\nint f();\n', '/* \\brief */\n\n// text\nint f();\n', true],
    ['/// \\brief\nint f();\n', '/// \\brief\nint /* x */ f();\n', true],
    ['int x = 1; // \\brief\n', 'int x /* a */ = 1; // \\brief\n', true],
    ['int x = 1; ///< \\brief\n', 'int x /** a */ = 1; ///< \\brief\n', true],
    // a group's first ordinary comment's fourth char (// <b> before another: no diagnostic in P); a tag
    ['// <b>\n// \\param z\nint f(int x);\n', '//  <b>\n// \\param z\nint f(int x);\n', true],
    ['// <b>\nint f(int x);\n', '// <b\nint f(int x);\n', true],
    // letters that become a command (\u202Eb: an unknown one)
    ['int x; // ab\n', 'int x; // a\\u202Eb\n', true],
    // a trailing comment that the variable takes before the one above it: a doc one, an ordinary one in P, one that
    // comes before another
    ['/// \\brief\nint x;\n', '/// \\brief\nint x; ///< y\n', true],
    ['/// \\brief\nint x;\n', '/// \\brief\nint x; // y\n', true],
    ['int x; // \\brief\n', 'int x; /* a */ // \\brief\n', true],
    // on a directive's line a comment attaches to nothing, in either reading
    ['/// \\param z\n#define X 1\nint v = 1;\n', '/// \\param z\n#define X 1 // note\nint v = 1;\n', false],
    ['#define X 1\nint v = 1;\n', '#define X 1 ///< \\param z\nint v = 1;\n', false],
    // a blank line put before an empty // (P: the doc comments no longer merge with it), or between two ordinary
    // comments with commands
    ['/// \\param z first\n/// foo\n//\nint f(int x, int y);\n', '/// \\param z first\n/// foo\n\n//\nint f(int x, int y);\n', true],
    ['// \\param z\n// \\param y\nint f(int x, int y);\n', '// \\param z\n\n// \\param y\nint f(int x, int y);\n', true],
    // a member of a group: from doc to ordinary (D: the group ends there), to another doc kind, one more; an ordinary
    // one with a ; (D: the attachment stops at it); an ordinary one parted by a blank line, taken away
    ['/// \\param z first\n/// foo\n/// \\param y last\nint f(int x, int y);\n', '/// \\param z first\n// foo\n/// \\param y last\nint f(int x, int y);\n', true],
    ['/// \\param z first\n/// foo\n/// \\param y last\nint f(int x, int y);\n', '/// \\param z first\n//! foo\n/// \\param y last\nint f(int x, int y);\n', false],
    ['/// \\param z first\n/// foo\nint f(int x, int y);\n', '/// \\param z first\n/// foo\n/// more\nint f(int x, int y);\n', false],
    ['/// \\param z\n// foo\nint f(int x);\n', '/// \\param z\n// a;b\nint f(int x);\n', true],
    ['/// \\param z\n\n// foo\nint f(int x);\n', '/// \\param z\n\n\nint f(int x);\n', true],
    // prose in an ordinary comment, as a license's is: none
    ['// (c) A <a@example.com>\nint f();\n', '// (c) A <a@example.org>\nint f();\n', false],
    ['// (c) A <a@example.com>\nint f();\n', '// (c) B <a@example.com>\nint f();\n', false],
  ];
  // the code's lines that are not blank, so that a line put in or taken out is none itself
  const lines = (f: string, t: string) => code(f, t)?.filter((l) => l.trim() !== '');
  for (const f of ['a.c', 'a.h', 'a.cc', 'a.hpp', 'a.cu'])
    for (const [b, a, differs] of rows) (differs ? assert.notDeepEqual : assert.deepEqual)(lines(f, b), lines(f, a), `${f} ${JSON.stringify(b)} ${JSON.stringify(a)}`);
  for (const f of ['a.c', 'a.cc']) {
    // P's opening: three chars (a third one makes a doc comment); a member's ordinary comment's opening, as D ends the
    // group there, a doc one's not
    assert.equal(marked(f, '// \\param x the value\nint f(int x);\n'), '⟪// \\param⟫‹ ›⟪x⟫‹ ›⟪t⟫‹he value›\nint f(int x);\n');
    assert.equal(
      marked(f, '/// \\param z first\n/// foo\n// bar\n/// \\param y last\nint f(int x, int y);\n'),
      '⟪///⟫‹ ›⟪\\param⟫‹ ›⟪z⟫‹ ›⟪f⟫‹irst›\n‹/// foo›\n⟪// ⟫‹bar›\n⟪///⟫‹ ›⟪\\param⟫‹ ›⟪y⟫‹ ›⟪l⟫‹ast›\nint f(int x, int y);\n',
    );
    // a trailing comment and the ordinary one in its column under it; the fourth char of a group's first ordinary one
    assert.equal(marked(f, 'int x; // a\n       // \\param z\nint f(int x);\n'), 'int x; ⟪// a⟫\n       ⟪// \\param⟫‹ ›⟪z⟫\nint f(int x);\n');
    assert.equal(marked(f, '// <b>\n// \\param z\nint f(int x);\n'), '⟪// <⟫‹b>›\n‹// \\param z›\nint f(int x);\n');
    // a comment on a directive's line: prose, and the group above it too
    assert.equal(marked(f, '/// \\param z\n#define X 1 // note\nint v = 1;\n'), '‹/// \\param z›\n#define X 1 ‹// note›\nint v = 1;\n');
    assert.equal(marked(f, '#define X 1 ///< \\param z\nint v = 1;\n'), '#define X 1 ‹///< \\param z›\nint v = 1;\n');
    // after a group a blank line parts from, the empty // and the next comment whole (P merges them with that group
    // but for the blank line); a trailing comment a variable takes, a comment in a declaration: their openings
    assert.equal(
      marked(f, '/// \\param z first\n/// foo\n\n//\n// x\nint f(int x, int y);\n'),
      '⟪///⟫‹ ›⟪\\param⟫‹ ›⟪z⟫‹ ›⟪f⟫‹irst›\n‹/// foo›\n\n⟪//⟫\n⟪// x⟫\nint f(int x, int y);\n',
    );
    assert.equal(marked(f, '/// \\brief\nint x; // y\n'), '⟪///⟫‹ ›⟪\\brief⟫\nint x; ⟪// ⟫‹y›\n');
    assert.equal(marked(f, '/// \\brief\nint /* x */ f();\n'), '⟪///⟫‹ ›⟪\\brief⟫\nint ⟪/* ⟫‹x */› f();\n');
    // two comments on a variable's line, one group; letters that become a command
    assert.equal(marked(f, 'int x; /* a */ // \\brief\n'), 'int x; ⟪/* a⟫‹ */› ⟪// ⟫‹\\bri›⟪ef⟫\n');
    assert.equal(marked(f, 'int x; // a\\u202Eb\n'), 'int x; ⟪// ⟫‹a›⟪\\u202Eb⟫\n');
  }
});

test('comments: both of clang\'s readings at their edges: directives, columns, a group\'s kind, the comments it opens (§125)', () => {
  // a # first on its line after a \ that ends the line before is a directive's too: clang starts the # at that \
  // (clang 18 reads none of these comments, with -fparse-all-comments or not); one after a directive ends is read
  for (const f of ['a.c', 'a.cc']) {
    assert.equal(marked(f, '\\\n#define X 1 // \\parm\nint v;\n'), '\\\n#define X 1 ‹// \\parm›\nint v;\n');
    assert.equal(marked(f, '\\ \n#define X 1 // \\parm\nint v;\n'), '\\ \n#define X 1 ‹// \\parm›\nint v;\n');
    assert.equal(marked(f, '#define S(x) \\\n#x // \\parm\nint v;\n'), '#define S(x) \\\n#x ‹// \\parm›\nint v;\n');
    assert.equal(marked(f, '#define Y 1 \\\n\n// \\parm\nint v;\n'), '#define Y 1 \\\n\n⟪// \\parm⟫\nint v;\n');
  }
  // (a.cc: each tells apart a reading one step off: a line's start in a comment or not, a group's first comment of no
  // kind (x/* */, its text not ending with */), the column a trailing group's next comment starts at, the < and the
  // opening of each comment a group opens, an empty // after a blank line, the line before a column's comment)
  const cases: [string, string, string[]?][] = [
    [' #//\\b', ' #‹//\\b›'],
    ['/*\\f*/x', '⟪/*\\f⟫‹*/›x'],
    ['///<\r//', '⟪///<⟫\r⟪//⟫'],
    ['i//\n//\\', 'i⟪//⟫\n⟪//\\⟫'],
    ['} //<\n//', '} ⟪//<⟫\n⟪//⟫', ['} //<', '//']],
    ['//\\\\<b=\n@', '⟪//\\⟫‹\\›⟪<b⟫‹=›\n@'],
    ['/**///@\n//', '⟪/**/⟫⟪//@⟫\n⟪//⟫'],
    ['/// <b\n//#', '‹/// <b›\n⟪//#⟫'],
    ['//\\f\n\n//\nf', '⟪//\\f⟫\n\n⟪//⟫\nf'],
    ['/*\n#*/i//\\b', '‹/*\n#*/›i⟪//\\b⟫'],
    ['/*\\f*/;/**/', '‹/*\\f*/›;‹/**/›'],
    [';/* *////\\e', ';‹/* */›‹///\\e›'],
    ['i //!<\\c\n //\n@', 'i ⟪//!<\\c⟫\n ⟪//⟫\n@'],
    ['//!<\\c\n //\n@', '⟪//!<⟫‹\\c›\n ⟪//⟫\n@'],
    ['i///<\\p\n// ;', 'i⟪///<\\p⟫\n⟪// ⟫‹;›'],
    ['#/**/1/* <b*/', '#⟪/**⟫‹/›1‹/* <b*/›'],
    ['//\\p\n//\n\n//\ni', '⟪//\\p⟫\n⟪//⟫\n\n⟪//⟫\ni'],
    ['<// <b\n// &\nv', '<⟪// <b⟫\n⟪// &⟫\nv'],
    ['//\n}/*<*/\n/* */', '‹//›\n}⟪/*<⟫‹*/›\n⟪/* ⟫‹*/›'],
    ['x/* *//* *///\\u', 'x⟪/* *⟫‹/›‹/* */›⟪//\\u⟫'],
    ['//&\n/**//* */\n//', '‹//&›\n⟪/**/⟫⟪/* ⟫‹*/›\n⟪//⟫'],
    ['v/* *///!<\r//!<\\c', 'v‹/* */›⟪//!<⟫\r⟪//!<\\c⟫'],
    ['/*\\pam\n\\deprecate*/i', '⟪/*\\pam⟫‹\n›⟪\\deprecate⟫‹*/›i'],
    ['int v0;  // \\t\n         //', 'int v0;  ⟪// \\t⟫\n         ⟪//⟫'],
  ];
  for (const [t, m, c] of cases) {
    assert.equal(marked('a.cc', t), m, JSON.stringify(t));
    if (c) assert.deepEqual(code('a.cc', t), c, JSON.stringify(t));
  }
});

test('comments: a C or C++ trailing comment that no declaration on its line takes is prose, as clang reads it (§126)', () => {
  // [before, after, whether clang -Wdocumentation's diagnostics differ in a reading]; each checked with clang 18, the
  // first ones as C and as C++, the others as C++
  const rows: [string, string, boolean][] = [
    // a function's declaration takes no trailing comment: its text none, its kind none (no declaration after it); a
    // variable's takes it
    ['int f(int x); // note\n', 'int f(int x); /// note\n', false],
    ['int f(int x); // \\brief x\n', 'int f(int x); // \\bried x\n', false],
    ['int f(int x); ///< \\brief x\n', 'int f(int x); ///< \\bried x\n', false],
    ['int v; // \\brief x\n', 'int v; // \\bried x\n', true],
    // in its parameters, before its attribute, a typedef of a pointer to a function: none; a pointer to a function, a
    // variable after it, a local one: the variable takes it
    ['int f(int x, // \\brief x\n      int y);\n', 'int f(int x, // \\bried x\n      int y);\n', false],
    ['int f(int x) // \\brief x\n  __attribute__((const));\n', 'int f(int x) // \\bried x\n  __attribute__((const));\n', false],
    ['typedef int (*cb)(void *ctx); // \\brief x\n', 'typedef int (*cb)(void *ctx); // \\bried x\n', false],
    ['int (*fp)(int x); // \\brief x\n', 'int (*fp)(int x); // \\bried x\n', true],
    ['int f(int x), y; // \\brief x\n', 'int f(int x), y; // \\bried x\n', true],
    ['void g(void) {\n  int y = 1; // \\brief x\n  (void)y;\n}\n', 'void g(void) {\n  int y = 1; // \\bried x\n  (void)y;\n}\n', true],
    // a typedef of a struct; a declaration after it takes it made no trailing one (a third /), not by its text
    ['typedef struct S S; // \\brief x\n', 'typedef struct S S; // \\bried x\n', false],
    ['int f(int x); // \\brief\nint w;\n', 'int f(int x); /// \\brief\nint w;\n', true],
    ['int f(int x); // note\nint w;\n', 'int f(int x); // nate\nint w;\n', false],
    // a function's with attributes, its definition, one of no parameters
    ['extern int f (int __x) __attribute__ ((__const__)); // \\brief x\n', 'extern int f (int __x) __attribute__ ((__const__)); // \\bried x\n', false],
    ['static inline int f(int x) { return x; } // \\brief x\n', 'static inline int f(int x) { return x; } // \\bried x\n', false],
    ['void f(void); // \\brief x\n', 'void f(void); // \\bried x\n', false],
  ];
  const cpp: [string, string, boolean][] = [
    // a template, a specialization, an operator; a variable directly initialized (T t(a *b)) takes it
    ['template<typename T> void t(T x); // \\brief x\n', 'template<typename T> void t(T x); // \\bried x\n', false],
    ['template<typename T> void t0(T x);\ntemplate<> void t0<int>(int x); // \\brief x\n', 'template<typename T> void t0(T x);\ntemplate<> void t0<int>(int x); // \\bried x\n', false],
    ['struct T { T(int); };\nint a = 1, b = 2;\nT t(a *b); // \\brief x\n', 'struct T { T(int); };\nint a = 1, b = 2;\nT t(a *b); // \\bried x\n', true],
    ['struct S0 {};\nbool operator==(const S0 &l, const S0 &r); // \\brief x\n', 'struct S0 {};\nbool operator==(const S0 &l, const S0 &r); // \\bried x\n', false],
    // a constructor, an explicit one, a destructor, a trailing return type, an alias, a member after a label, a const
    // one, a deleted one
    ['struct X {\n  X(int x); // \\brief x\n};\n', 'struct X {\n  X(int x); // \\bried x\n};\n', false],
    ['struct X {\n  explicit X(int x); // \\brief x\n};\n', 'struct X {\n  explicit X(int x); // \\bried x\n};\n', false],
    ['struct X {\n  virtual ~X(); // \\brief x\n};\n', 'struct X {\n  virtual ~X(); // \\bried x\n};\n', false],
    ['auto f(int x) -> int; // \\brief x\n', 'auto f(int x) -> int; // \\bried x\n', false],
    ['using U = int (*)(int x); // \\brief x\n', 'using U = int (*)(int x); // \\bried x\n', false],
    ['class C {\npublic: int f(int x); // \\brief x\n};\n', 'class C {\npublic: int f(int x); // \\bried x\n};\n', false],
    ['struct X {\n  int f(int x) const; // \\brief x\n};\n', 'struct X {\n  int f(int x) const; // \\bried x\n};\n', false],
    ['int f(int x) = delete; // \\brief x\n', 'int f(int x) = delete; // \\bried x\n', false],
    // a field, a pointer to a function as one (clang 18 reads no comment of a field in C), a variable with braces; the
    // member after a constructor, made no trailing one
    ['struct X {\n  int m; // \\brief x\n};\n', 'struct X {\n  int m; // \\bried x\n};\n', true],
    ['struct S {\n  int (*open)(const char *p); // \\brief x\n};\n', 'struct S {\n  int (*open)(const char *p); // \\bried x\n};\n', true],
    ['struct T { T(int); };\nT s{1}; // \\brief x\n', 'struct T { T(int); };\nT s{1}; // \\bried x\n', true],
    ['struct X {\n  X(int x); // \\brief\n  int m;\n};\n', 'struct X {\n  X(int x); /// \\brief\n  int m;\n};\n', true],
  ];
  // the code's lines that are not blank, so that a line put in or taken out is none itself
  const lines = (f: string, t: string) => code(f, t)?.filter((l) => l.trim() !== '');
  const check = (f: string, [b, a, differs]: [string, string, boolean]) =>
    (differs ? assert.notDeepEqual : assert.deepEqual)(lines(f, b), lines(f, a), `${f} ${JSON.stringify(b)} ${JSON.stringify(a)}`);
  for (const f of ['a.c', 'a.h', 'a.cc', 'a.hpp', 'a.cu']) for (const r of rows) check(f, r);
  for (const f of ['a.cc', 'a.hpp']) for (const r of cpp) check(f, r);
  for (const f of ['a.c', 'a.cc']) {
    // a function's line: none of it; a variable's: what -Wdocumentation reads; a declaration after it would take it made
    // no trailing one: its opening (P's three chars, a doc one's <)
    assert.equal(marked(f, 'int f(int x); // \\brief x\n'), 'int f(int x); ‹// \\brief x›\n');
    assert.equal(marked(f, 'int v; // \\brief x\n'), 'int v; ⟪// \\brief⟫‹ ›⟪x⟫\n');
    assert.equal(marked(f, 'int f(int x); // \\brief\nint w;\n'), 'int f(int x); ⟪// ⟫‹\\brief›\nint w;\n');
    assert.equal(marked(f, 'int f(int x); ///< \\brief x\nint w;\n'), 'int f(int x); ⟪///<⟫‹ \\brief x›\nint w;\n');
    // in a function's parameters; after a typedef's struct; a pointer to a function, a variable
    assert.equal(marked(f, 'int f(int x, // \\brief x\n      int y);\n'), 'int f(int x, ‹// \\brief x›\n      int y);\n');
    assert.equal(marked(f, 'typedef struct {\n  int m;\n} U; // \\brief x\n'), 'typedef struct {\n  int m;\n} U; ‹// \\brief x›\n');
    assert.equal(marked(f, 'int (*fp)(int x); ///< \\brief x\n'), 'int (*fp)(int x); ⟪///<⟫‹ ›⟪\\brief⟫‹ ›⟪x⟫\n');
    // a declaration before it on its line: kept (clang lexes the comment after a variable there is done, which this
    // does not follow)
    assert.equal(marked(f, 'int a1; int f(int x); // \\brief x\n'), 'int a1; int f(int x); ⟪// \\brief⟫‹ ›⟪x⟫\n');
  }
  // a function that may be a variable directly initialized (T t(a *b)): kept, one whose parameter has a type the text
  // declares (int t(I)): none (§127); a constructor; a class's head (a member after it would take it made no trailing
  // one: its opening); a template's head; a variable with braces
    assert.equal(marked('a.cc', 'struct T { T(int); };\nint a = 1, b = 2;\nT t(a *b); // \\brief x\n'), 'struct T { T(int); };\nint a = 1, b = 2;\nT t(a *b); ⟪// \\brief⟫‹ ›⟪x⟫\n');
    assert.equal(marked('a.cc', 'typedef int I;\nint t(I); // \\brief x\n'), 'typedef int I;\nint t(I); ‹// \\brief x›\n');
    assert.equal(marked('a.cc', 'struct X {\n  X(int x); // \\brief x\n};\n'), 'struct X {\n  X(int x); ‹// \\brief x›\n};\n');
    assert.equal(marked('a.cc', 'struct S { // \\brief x\n  int m;\n};\n'), 'struct S { ⟪// ⟫‹\\brief x›\n  int m;\n};\n');
    assert.equal(marked('a.cc', 'struct S { ///< \\brief x\n  int m;\n};\n'), 'struct S { ⟪///<⟫‹ \\brief x›\n  int m;\n};\n');
    assert.equal(marked('a.cc', 'template<typename T> // \\brief x\nvoid t(T x);\n'), 'template<typename T> ‹// \\brief x›\nvoid t(T x);\n');
    assert.equal(marked('a.cc', 'struct S { int m; }; struct S s{}; // \\brief x\n'), 'struct S { int m; }; struct S s{}; ⟪// \\brief⟫‹ ›⟪x⟫\n');
});

test('comments: what a C or C++ statement declares, at its edges: directives, strings, labels, operators, heads, tails (§126)', () => {
  // each checked with clang 18 as C++: where a trailing comment's text is prose, clang reads it in neither reading (\brief
  // made \bried changes no diagnostic); where it is code, the declaration takes it or this does not know it does not
  const cases: [string, string][] = [
    ['int f(int x\n#define Q 1\n); // \\brief x\n', 'int f(int x\n#define Q 1\n); ‹// \\brief x›\n'],
    ['int f(int x, \\\n int y); // \\brief x\n', 'int f(int x, \\\n int y); ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['int f(const char *s = "a;b"); // \\brief x\n', 'int f(const char *s = «"a;b"»); ‹// \\brief x›\n'],
    ['int f(const char *s = R"(;)"); // \\brief x\n', 'int f(const char *s = «R"(;)"»); ‹// \\brief x›\n'],
    ['int f(char c = \';\'); // \\brief x\n', 'int f(char c = «\';\'»); ‹// \\brief x›\n'],
    ['int f(int x = 1\'000); // \\brief x\n', 'int f(int x = 1\'000); ‹// \\brief x›\n'],
    ['double f(double x = 1e+5); // \\brief x\n', 'double f(double x = 1e+5); ‹// \\brief x›\n'],
    ['class C {\npublic:\n  int f(int x); // \\brief x\n};\n', 'class C {\npublic:\n  int f(int x); ‹// \\brief x›\n};\n'],
    ['class C { public: int m; // \\brief x\n};\n', 'class C { public: int m; ⟪// \\brief⟫‹ ›⟪x⟫\n};\n'],
    ['class C { public: int f(int x); // \\brief x\n};\n', 'class C { public: int f(int x); ‹// \\brief x›\n};\n'],
    ['struct S { int operator()(int x); // \\brief x\n};\n', 'struct S { int operator()(int x); ‹// \\brief x›\n};\n'],
    ['struct S { bool operator<(const S &o) const; // \\brief x\n};\n', 'struct S { bool operator<(const S &o) const; ‹// \\brief x›\n};\n'],
    ['struct S { operator int() const; // \\brief x\n};\n', 'struct S { operator int() const; ‹// \\brief x›\n};\n'],
    ['decltype(1) f(int x); // \\brief x\n', 'decltype(1) f(int x); ‹// \\brief x›\n'],
    ['alignas(8) int v; // \\brief x\n', 'alignas(8) int v; ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['[[nodiscard]] int f(int x); // \\brief x\n', '[[nodiscard]] int f(int x); ‹// \\brief x›\n'],
    ['extern "C" int f(int x); // \\brief x\n', 'extern «"C"» int f(int x); ‹// \\brief x›\n'],
    ['extern "C" {\nint f(int x); // \\brief x\n}\n', 'extern «"C"» {\nint f(int x); ‹// \\brief x›\n}\n'],
    ['namespace n { int f(int x); }\nint n::f(int x) { return x; } // \\brief x\n', 'namespace n { int f(int x); }\nint n::f(int x) { return x; } ‹// \\brief x›\n'],
    ['struct S { ~S(); // \\brief x\n};\n', 'struct S { ~S(); ‹// \\brief x›\n};\n'],
    ['int *f(int x); // \\brief x\n', 'int *f(int x); ‹// \\brief x›\n'],
    ['int &g(); int f(int x); // \\brief x\n', 'int &g(); int f(int x); ‹// \\brief x›\n'],
    ['void g(int *p) { *p = 1; // \\brief x\n}\n', 'void g(int *p) { *p = 1; ⟪// \\brief⟫‹ ›⟪x⟫\n}\n'],
    ['template<class T> struct V {};\nV<int> f(int x); // \\brief x\n', 'template<class T> struct V {};\nV<int> f(int x); ‹// \\brief x›\n'],
    ['enum E { A, // \\brief x\n  B };\n', 'enum E { A, ⟪// \\brief⟫‹ ›⟪x⟫\n  B };\n'],
    ['typedef struct {\n  int m;\n} U; // \\brief x\n', 'typedef struct {\n  int m;\n} U; ‹// \\brief x›\n'],
    ['typedef struct { int m; } U, *P; // \\brief x\n', 'typedef struct { int m; } U, *P; ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['struct R { int m; } r; // \\brief x\n', 'struct R { int m; } r; ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['static_assert(1, "x"); // \\brief x\n', 'static_assert(1, «"x"»); ‹// \\brief x›\n'],
    ['int g() { return 1; // \\brief x\n}\n', 'int g() { return 1; ‹// \\brief x›\n}\n'],
    ['int f(int (*cb)(int)); // \\brief x\n', 'int f(int (*cb)(int)); ‹// \\brief x›\n'],
    ['int f(int a[3]); // \\brief x\n', 'int f(int a[3]); ‹// \\brief x›\n'],
    ['int f(...); // \\brief x\n', 'int f(...); ‹// \\brief x›\n'],
    ['int f(int x, ...); // \\brief x\n', 'int f(int x, ...); ‹// \\brief x›\n'],
    ['struct T { T(int); };\nint a = 1;\nT t(a); // \\brief x\n', 'struct T { T(int); };\nint a = 1;\nT t(a); ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['typedef int I;\nint t(I); // \\brief x\n', 'typedef int I;\nint t(I); ‹// \\brief x›\n'],
    ['typedef int A;\nvoid t(A *b); // \\brief x\n', 'typedef int A;\nvoid t(A *b); ‹// \\brief x›\n'],
    ['struct A;\nint t(A *b, const char *p); // \\brief x\n', 'struct A;\nint t(A *b, const char *p); ‹// \\brief x›\n'],
    ['int f(int x) noexcept; // \\brief x\n', 'int f(int x) noexcept; ‹// \\brief x›\n'],
    ['int f(int x) throw(); // \\brief x\n', 'int f(int x) throw(); ‹// \\brief x›\n'],
    ['auto f(int x) -> int (*)(int); // \\brief x\n', 'auto f(int x) -> int (*)(int); ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['int f(int x) asm("g"); // \\brief x\n', 'int f(int x) asm(«"g"»); ‹// \\brief x›\n'],
    ['int f(int x) __attribute__((const)); // \\brief x\n', 'int f(int x) __attribute__((const)); ‹// \\brief x›\n'],
    ['struct S { virtual int f(int x) = 0; // \\brief x\n};\n', 'struct S { virtual int f(int x) = 0; ‹// \\brief x›\n};\n'],
    ['int v = [](int x) { return x; }(1); // \\brief x\n', 'int v = [](int x) { return x; }(1); ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['struct S0 {};\nstruct X : S0 {\n  X(int x); // \\brief x\n};\n', 'struct S0 {};\nstruct X : S0 {\n  X(int x); ‹// \\brief x›\n};\n'],
    ['template<class T> struct Z {\n  Z(T x); // \\brief x\n};\n', 'template<class T> struct Z {\n  Z(T x); ‹// \\brief x›\n};\n'],
    ['#define MACRO(x)\nstruct X {\n  MACRO(x); // \\brief x\n};\n', '#define MACRO(x)\nstruct X {\n  MACRO(x); ‹// \\brief x›\n};\n'],
    ['int f(int x);\nvoid g() { f(1); // \\brief x\n}\n', 'int f(int x);\nvoid g() { f(1); ‹// \\brief x›\n}\n'],
    ['void g() { for (;;) { break; // \\brief x\n  } }\n', 'void g() { for (;;) { break; ⟪// \\brief⟫‹ ›⟪x⟫\n  } }\n'],
    ['void g() { throw 1; // \\brief x\n}\n', 'void g() { throw 1; ‹// \\brief x›\n}\n'],
    ['template<typename T> // \\brief x\nvoid t(T x);\n', 'template<typename T> ‹// \\brief x›\nvoid t(T x);\n'],
    ['template<typename T, // \\brief x\n         typename U>\nvoid t(T x, U y);\n', 'template<typename T, ‹// \\brief x›\n         typename U>\nvoid t(T x, U y);\n'],
    ['template<typename T> struct W; // \\brief x\n', 'template<typename T> struct W; ‹// \\brief x›\n'],
    ['template<typename T> int tv = 1; // \\brief x\n', 'template<typename T> int tv = 1; ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['using I = int; // \\brief x\n', 'using I = int; ‹// \\brief x›\n'],
    ['namespace m { int f(int); }\nusing m::f; // \\brief x\n', 'namespace m { int f(int); }\nusing m::f; ‹// \\brief x›\n'],
    ['int f(int x), // \\brief x\n  g(int y);\n', 'int f(int x), ⟪// \\brief⟫‹ ›⟪x⟫\n  g(int y);\n'],
    ['struct S { static int f(int x); // \\brief x\n};\n', 'struct S { static int f(int x); ‹// \\brief x›\n};\n'],
    ['struct S { int m = 1; // \\brief x\n};\n', 'struct S { int m = 1; ⟪// \\brief⟫‹ ›⟪x⟫\n};\n'],
    ['struct S { int (*open)(const char *p); // \\brief x\n};\n', 'struct S { int (*open)(const char *p); ⟪// \\brief⟫‹ ›⟪x⟫\n};\n'],
    ['struct S { friend int f(S s); // \\brief x\n};\n', 'struct S { friend int f(S s); ‹// \\brief x›\n};\n'],
    ['struct S { S(const S &o) = default; // \\brief x\n};\n', 'struct S { S(const S &o) = default; ‹// \\brief x›\n};\n'],
    ['struct S { S() noexcept; // \\brief x\n};\n', 'struct S { S() noexcept; ‹// \\brief x›\n};\n'],
    ['struct S { S(int x) {} // \\brief x\n};\n', 'struct S { S(int x) {} ‹// \\brief x›\n};\n'],
    ['struct S { int x; S(int y) : x(y) {} // \\brief x\n};\n', 'struct S { int x; S(int y) : x(y) {} ⟪// \\brief⟫‹ ›⟪x⟫\n};\n'],
    ['struct S { int a; }; struct S s = {1}; // \\brief x\n', 'struct S { int a; }; struct S s = {1}; ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['int f(int x) { return x; } int v; // \\brief x\n', 'int f(int x) { return x; } int v; ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['int v; int f(int x) { return x; } // \\brief x\n', 'int v; int f(int x) { return x; } ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['const int &f(const int &x); // \\brief x\n', 'const int &f(const int &x); ‹// \\brief x›\n'],
    ['int f(int &&x); // \\brief x\n', 'int f(int &&x); ‹// \\brief x›\n'],
    ['unsigned long f(unsigned long x); // \\brief x\n', 'unsigned long f(unsigned long x); ‹// \\brief x›\n'],
    ['static int f(int); // \\brief x\n', 'static int f(int); ‹// \\brief x›\n'],
    ['int f(int x)\n// \\brief x\n;\n', 'int f(int x)\n‹// \\brief x›\n;\n'],
    ['int f(int x) // \\brief x\n;\n', 'int f(int x) ‹// \\brief x›\n;\n'],
    ['int f(int x\n#if 1\n, int y\n#endif\n); // \\brief x\n', 'int f(int x\n#if 1\n, int y\n#endif\n); ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['int f(int x\n#undef Q\n); // \\brief x\n', 'int f(int x\n#undef Q\n); ‹// \\brief x›\n'],
    ['int f(int x\n#\n); // \\brief x\n', 'int f(int x\n#\n); ‹// \\brief x›\n'],
    ['int f(int x\n# 3 "a.cc"\n); // \\brief x\n', 'int f(int x\n# 3 «"a.cc"»\n); ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['int f(int x\n#/**/define Q 1\n); // \\brief x\n', 'int f(int x\n#‹/**/›define Q 1\n); ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['int f(int x\n  #  define Q 1\n); // \\brief x\n', 'int f(int x\n  #  define Q 1\n); ‹// \\brief x›\n'],
    ['int f(int x\n#pragma clang diagnostic ignored "-Wunused"\n); // \\brief x\n', 'int f(int x\n#pragma clang diagnostic ignored «"-Wunused"»\n); ‹// \\brief x›\n'],
    ['int v\n#define Q 1\n; // \\brief x\n', 'int v\n#define Q 1\n; ‹// \\brief x›\n'],
    ['#define BEGIN\nBEGIN\n#define Q 1\nvoid f(void); // \\brief x\n', '#define BEGIN\nBEGIN\n#define Q 1\nvoid f(void); ‹// \\brief x›\n'],
    ['int v = 1,\n#pragma clang diagnostic ignored "-Wunused"\n w; // \\brief x\n', 'int v = 1,\n#pragma clang diagnostic ignored «"-Wunused"»\n w; ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['struct T0 {};\nstruct S { // \\brief x\n  int m;\n};\n', 'struct T0 {};\nstruct S { ⟪// ⟫‹\\brief x›\n  int m;\n};\n'],
    ['struct T0 {};\nstruct S { /// \\brief x\n  int m;\n};\n', 'struct T0 {};\nstruct S { ⟪///⟫‹ ›⟪\\brief⟫‹ ›⟪x⟫\n  int m;\n};\n'],
    ['struct T0 {};\nstruct S { ///< \\brief x\n  int m;\n};\n', 'struct T0 {};\nstruct S { ⟪///<⟫‹ \\brief x›\n  int m;\n};\n'],
    ['struct T0 {};\nstruct S : T0 { // \\brief x\n  int m;\n};\n', 'struct T0 {};\nstruct S : T0 { ⟪// ⟫‹\\brief x›\n  int m;\n};\n'],
    ['struct T0 {};\nclass C final { // \\brief x\n  int m;\n};\n', 'struct T0 {};\nclass C final { ⟪// ⟫‹\\brief x›\n  int m;\n};\n'],
    ['struct T0 {};\nenum E { // \\brief x\n  A };\n', 'struct T0 {};\nenum E { ⟪// ⟫‹\\brief x›\n  A };\n'],
    ['struct T0 {};\nenum class F : int { // \\brief x\n  A };\n', 'struct T0 {};\nenum class F : int { ⟪// ⟫‹\\brief x›\n  A };\n'],
    ['struct T0 {};\nstruct { int m; } s; // \\brief x\n', 'struct T0 {};\nstruct { int m; } s; ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['struct T0 {};\nstruct S2 { int m; }; // \\brief x\n', 'struct T0 {};\nstruct S2 { int m; }; ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['struct T0 {};\nunion { int a; float b; } u; // \\brief x\n', 'struct T0 {};\nunion { int a; float b; } u; ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['struct T0 {};\nstruct S3 { struct S4 { int n; } s4; // \\brief x\n};\n', 'struct T0 {};\nstruct S3 { struct S4 { int n; } s4; ⟪// \\brief⟫‹ ›⟪x⟫\n};\n'],
  ];
  for (const [t, m] of cases) assert.equal(marked('a.cc', t), m, JSON.stringify(t));
});

test('comments: what a C or C++ statement declares, one step off: the texts that tell each step apart (§126)', () => {
  // this module's readings, not checked with clang (most are not C++): each text reads otherwise if one condition of
  // the statement scanner or of cDecl goes the other way (the mutants of §126 that the tests above do not tell apart)
  const cases: [string, string][] = [
    ['d//\n#', 'd‹//›\n#'],
    [':{//\\b', ':{⟪//\\b⟫'],
    [')//\rR""', ')‹//›\rR«""»'],
    [' #//\\p\n)', ' #‹//\\p›\n)'],
    ['//\\b\n;//', '‹//\\b›\n;‹//›'],
    ['goto//\\b', 'goto⟪//\\b⟫'],
    ['/*\\b*/;//', '‹/*\\b*/›;‹//›'],
    ['class//\\b', 'class⟪//\\b⟫'],
    ['enum://\\b', 'enum:⟪//\\b⟫'],
    ['using//\\b', 'using⟪//\\b⟫'],
    ['slots)//\\b', 'slots)⟪//\\b⟫'],
    ['~/*\\p*/();', '~‹/*\\p*/›();'],
    ['\'{\n~();//\\b', '\'{\n~();⟪//\\b⟫'],
    ['i f*();//\\b', 'i f*();⟪//\\b⟫'],
    ['throwi;//\\b', 'throwi;⟪//\\b⟫'],
    ['typedef//\\b', 'typedef⟪//\\b⟫'],
    ['#//\r\nR/*\\p*/', '#‹//\r›\nR⟪/*\\p⟫‹*/›'],
    ['T t(a*);//\\b', 'T t(a*);‹//\\b›'],
    ['i f(\'\n);//\\b', 'i f(\'\n);⟪//\\b⟫'],
    ['i f(...)//\\b', 'i f(...)⟪//\\b⟫'],
    ['i f(x)R;//\\b', 'i f(x)R;⟪//\\b⟫'],
    ['i$(\nx); //\\b', 'i$(\nx); ⟪//\\b⟫'],
    ['v f()&&;//\\b', 'v f()&&;‹//\\b›'],
    ['v f()or;//\\b', 'v f()or;⟪//\\b⟫'],
    ['virtual{//\\b', 'virtual{⟪//\\b⟫'],
    ['&typedef;//\\b', '&typedef;⟪//\\b⟫'],
    ['Sbreak;/*\\b*/', 'Sbreak;⟪/*\\b⟫‹*/›'],
    ['enum b E{//\\b', 'enum b E{⟪//\\b⟫'],
    ['i _(ié)//\\b\n;', 'i _(ié)⟪//\\b⟫\n;'],
    ['i f(\\ \n);//\\b', 'i f(\\ \n);‹//\\b›'],
    ['i f(i $);//\\b', 'i f(i $);‹//\\b›'],
    ['throw{}.;//\\b', 'throw{}.;⟪//\\b⟫'],
    ['::~()->::;//\\b', '::~()->::;‹//\\b›'],
    ['_()f(int)x;//\\b', '_()f(int)x;⟪//\\b⟫'],
    ['i f(,i//\\b\ni);', 'i f(,i⟪//\\b⟫\ni);'],
    ['i f(/**/);//\\b', 'i f(‹/**/›);‹//\\b›'],
    ['typedef{}1//\\b', 'typedef{}1⟪//\\b⟫'],
    ['::~()&//\\b\nint;', '::~()&⟪//\\b⟫\nint;'],
    ['i f(int,&);//\\b', 'i f(int,&);⟪//\\b⟫'],
    ['static f();//\\b', 'static f();⟪//\\b⟫'],
    ['typedef///\\b\ni;', 'typedef‹///\\b›\ni;'],
    ['typedef//\\b\n\'\'{', 'typedef⟪//\\⟫‹b›\n«\'\'»{'],
    ['using\'\'/*\\p*/=;', 'using«\'\'»‹/*\\p*/›=;'],
    ['using{}\n\'\';//\\b', 'using{}\n«\'\'»;⟪//\\b⟫'],
    ['v&&f(void);//\\b', 'v&&f(void);‹//\\b›'],
    ['int()é(int);//\\b', 'int()é(int);⟪//\\b⟫'],
    ['operator(=);//\\b', 'operator(=);⟪//\\b⟫'],
    ['struct X/*\\b*/:{', 'struct X‹/*\\b*/›:{'],
    ['struct\'\'~();//\\b', 'struct«\'\'»~();⟪//\\b⟫'],
    ['t<>E()->*{/*\\b*/', 't<>E()->*{‹/*\\b*/›'],
    ['::int f(...);//\\b', '::int f(...);‹//\\b›'],
    ['i R"()"(...);//\\b', 'i «R"()"»(...);⟪//\\b⟫'],
    ['i f(int[3]T);//\\b', 'i f(int[3]T);‹//\\b›'],
    ['n::(){return;//\\b', 'n::(){return;⟪//\\b⟫'],
    ['operator()n);//\\b', 'operator()n);⟪//\\b⟫'],
    ['operator=(0);//\\b', 'operator=(0);‹//\\b›'],
    ['using I\'\'/*\\p*/=;', 'using I«\'\'»⟪/*\\⟫‹p*/›=;'],
    ['v f struct();//\\b', 'v f struct();⟪//\\b⟫'],
    ['![[]]i f(int);//\\b', '![[]]i f(int);⟪//\\b⟫'],
    ['[a[]]i f(int);//\\b', '[a[]]i f(int);⟪//\\b⟫'],
    ['enum{i é(n);/*\\b*/', 'enum{i é(n);⟪/*\\b⟫‹*/›'],
    ['i f()=delete+;//\\b', 'i f()=delete+;⟪//\\b⟫'],
    ['i f()=deletea;//\\b', 'i f()=deletea;⟪//\\b⟫'],
    ['i f()=idelete;//\\b', 'i f()=idelete;⟪//\\b⟫'],
    ['i f(i//\\b\n/* */y);', 'i f(i‹//\\b›\n‹/* */›y);'],
    ['i f(x)=delete;//\\b', 'i f(x)=delete;‹//\\b›'],
    ['i g(0){return;//\\b', 'i g(0){return;‹//\\b›'],
    ['struct X~{X();//\\b', 'struct X~{X();‹//\\b›'],
    ['struct=X{\nX()const;//\\b', 'struct=X{\nX()const;⟪//\\b⟫'],
    ['template enum{//\\b', 'template enum{‹//\\b›'],
    ['::T _()->V<>;/*\\b*/', '::T _()->V<>;‹/*\\b*/›'],
    ['casedelete[[; ///<\n', 'casedelete[[; ‹///<›\n'],
    ['class{public:}i//\\b', 'class{public:}i⟪//\\b⟫'],
    ['int::(-)[[]];/*\\b*/', 'int::(-)[[]];⟪/*\\b⟫‹*/›'],
    ['struct X({\nX()const;//\\b', 'struct X({\nX()const;⟪//\\b⟫'],
    ['struct->X{\nX();//\\b', 'struct->X{\nX();‹//\\b›'],
    ['u f(double=1\');//\\b', 'u f(double=1\');⟪//\\b⟫'],
    ['explicit()f();/*\\b*/', 'explicit()f();‹/*\\b*/›'],
    ['i f(\n#define///\\b\n);', 'i f(\n#define⟪///\\b⟫\n);'],
    ['i f(int(*)::());//\\b', 'i f(int(*)::());⟪//\\b⟫'],
    ['i t(A,const=0p);//\\b', 'i t(A,const=0p);‹//\\b›'],
    ['union V<>::(){/*\\b*/', 'union V<>::(){‹/*\\b*/›'],
    ['#if 1\noperator); //\n\n', '#if 1\noperator); ‹//›\n\n'],
    ['a()::T o(T t=());//\\b', 'a()::T o(T t=());‹//\\b›'],
    ['i f(){{return;}i;//\\b', 'i f(){{return;}i;⟪//\\b⟫'],
    ['int f(int x; // note\n', 'int f(int x; ‹// note›\n'],
    ['template<t>struct//\\b', 'template<t>struct⟪//\\b⟫'],
    ['c public:i f(int);//\\b', 'c public:i f(int);⟪//\\b⟫'],
    ['class C final int{//\\b', 'class C final int{⟪//\\b⟫'],
    ['i g();virtual f();//\\b', 'i g();virtual f();‹//\\b›'],
    ['c public:\ni f(int);//\\b', 'c public:\ni f(int);‹//\\b›'],
    ['i f(int/*\\p*/#define\n);', 'i f(int⟪/*\\p⟫‹*/›#define\n);'],
    ['template<t>dstruct;//\\b', 'template<t>dstruct;⟪//\\b⟫'],
    ['template<t>structW;//\\b', 'template<t>structW;⟪//\\b⟫'],
    ['//\\p\nalignas()S()[[]];//', '⟪//\\p⟫\nalignas()S()[[]];⟪//⟫'],
    ['extern""u é(a<())=0{//\\b', 'extern«""»u é(a<())=0{⟪//\\b⟫'],
    ['int f(..x); // \\brief x\n', 'int f(..x); ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['int f(.x.); // \\brief x\n', 'int f(.x.); ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['extern R"()"i f(int);//\\b', 'extern «R"()"»i f(int);‹//\\b›'],
    ['template<c>struct{}%;//\\b', 'template<c>struct{}%;⟪//\\b⟫'],
    ['T f(a * b) &; // \\brief x\n', 'T f(a * b) &; ‹// \\brief x›\n'],
    ['t<>struct{}V<>f(...x);//\\b', 't<>struct{}V<>f(...x);⟪//\\b⟫'],
    ['int \u0080f(int x); // \\brief x\n', 'int \u0080f(int x); ‹// \\brief x›\n'],
    ['typedef struct{t<>T(T);//\\b', 'typedef struct{t<>T(T);‹//\\b›'],
    ['int f(...[[ );  // \\brief x\n', 'int f(...[[ );  ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['t<>typedef struct_ Z{Z()const;//\\b', 't<>typedef struct_ Z{Z()const;⟪//\\b⟫'],
    ['int f(A<B>::C *); // \\brief x\n', 'int f(A<B>::C *); ‹// \\brief x›\n'],
    ['int f(int *(*x)); // \\brief x\n', 'int f(int *(*x)); ‹// \\brief x›\n'],
    ['int f(int x) [3]; // \\brief x\n', 'int f(int x) [3]; ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['struct{struct X final{X();//\\b', 'struct{struct X final{X();‹//\\b›'],
    ['int f(T a[3](int)); // \\brief x\n', 'int f(T a[3](int)); ‹// \\brief x›\n'],
    ['A:: void ::f(a * b); // \\brief x\n', 'A:: void ::f(a * b); ‹// \\brief x›\n'],
    ['v g(){template<>::Y n::(1);/*\\b*/', 'v g(){template<>::Y n::(1);⟪/*\\b⟫‹*/›'],
    ['int operator(a(int x); // \\brief x\n', 'int operator(a(int x); ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['struct{template<c>::T $(){}n;/*\\b*/', 'struct{template<c>::T $(){}n;⟪/*\\b⟫‹*/›'],
    ['T f(a * b) const [[x]]; // \\brief x\n', 'T f(a * b) const [[x]]; ‹// \\brief x›\n'],
    ['int f(T a [[x]] (int)); // \\brief x\n', 'int f(T a [[x]] (int)); ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['bool operator!)x(int a); // \\brief x\n', 'bool operator!)x(int a); ‹// \\brief x›\n'],
    ['int f(int, A<int> (*x)); // \\brief x\n', 'int f(int, A<int> (*x)); ‹// \\brief x›\n'],
    ['int f(int x = R"(a)"/** \\brief x */);\n', 'int f(int x = «R"(a)"»‹/** \\brief x */›);\n'],
    ['struct S { S::f(a * b); // \\brief x\n};\n', 'struct S { S::f(a * b); ⟪// \\brief⟫‹ ›⟪x⟫\n};\n'],
    ['\nint v; //< \\brief x\n       // \\brief y\n', '\nint v; ⟪//< \\brief⟫‹ ›⟪x⟫\n       ⟪// \\brief⟫‹ ›⟪y⟫\n'],
    [';\\\n\n#define A\nint f(int x); // \\brief x\n', ';\\\n\n#define A\nint f(int x); ‹// \\brief x›\n'],
    [';\\\r\n#define A\nint f(int x); // \\brief x\n', ';\\\r\n#define A\nint f(int x); ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    [';\\\r\r#define A\nint f(int x); // \\brief x\n', ';\\\r\r#define A\nint f(int x); ‹// \\brief x›\n'],
    ['int f<:const char *s = R"(;)"); // \\brief x\n', 'int f<:const char *s = «R"(;)"»); ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['int f(int x)\n#define A \\\r\nint v; // \\brief x\n', 'int f(int x)\n#define A \\\r\nint v; ‹// \\brief x›\n'],
    ['int f(int x)\n#define A \\\r\rint v; // \\brief x\n', 'int f(int x)\n#define A \\\r\rint v; ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['int f(int x)\n#define A \\x\nint v; // \\brief x\n', 'int f(int x)\n#define A \\x\nint v; ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['x __attribute__((a)) ::f(int y); // \\brief x\n', 'x __attribute__((a)) ::f(int y); ‹// \\brief x›\n'],
    ['int f(const char *s = LR"(a"b)"); // \\brief x\n', 'int f(const char *s = L«R"(a"b)"»); ‹// \\brief x›\n'],
    ['typedef myclass { T t(a * b); // \\brief x\n} M;\n', 'typedef myclass { T t(a * b); ⟪// \\brief⟫‹ ›⟪x⟫\n} M;\n'],
    ['typedef enum class E { T t(a * b); // \\brief x\n} F;\n', 'typedef enum class E { T t(a * b); ⟪// \\brief⟫‹ ›⟪x⟫\n} F;\n'],
    ['template<class T>\n/// \\brief x\ntemplate<class U> int A<T>::f(U);\n', 'template<class T>\n‹/// \\brief x›\ntemplate<class U> int A<T>::f(U);\n'],
    ['void f() { T t(a * b); // \\brief x\n}\n', 'void f() { T t(a * b); ⟪// \\brief⟫‹ ›⟪x⟫\n}\n'],
    ['return { T t(a * b); // \\brief x\n};\n', 'return { T t(a * b); ⟪// \\brief⟫‹ ›⟪x⟫\n};\n'],
    ['using A = struct { T t(a * b); // \\brief x\n};\n', 'using A = struct { T t(a * b); ⟪// \\brief⟫‹ ›⟪x⟫\n};\n'],
    ['int x\n#if 1\n#endif\n{ T t(a * b); // \\brief x\n}\n', 'int x\n#if 1\n#endif\n{ T t(a * b); ⟪// \\brief⟫‹ ›⟪x⟫\n}\n'],
    ['enum E { T t(a * b); // \\brief x\n};\n', 'enum E { T t(a * b); ⟪// \\brief⟫‹ ›⟪x⟫\n};\n'],
    ['struct S s = { T t(a * b); // \\brief x\n};\n', 'struct S s = { T t(a * b); ⟪// \\brief⟫‹ ›⟪x⟫\n};\n'],
    ['M(x) { T t(a * b); // \\brief x\n}\n', 'M(x) { T t(a * b); ⟪// \\brief⟫‹ ›⟪x⟫\n}\n'],
    ['enum class A B { T t(a * b); // \\brief x\n};\n', 'enum class A B { T t(a * b); ⟪// \\brief⟫‹ ›⟪x⟫\n};\n'],
    ['template<class T> struct S { S(a * b); // \\brief x\n};\n', 'template<class T> struct S { S(a * b); ‹// \\brief x›\n};\n'],
    ['struct alignas(8) S { S(a * b); // \\brief x\n};\n', 'struct alignas(8) S { S(a * b); ‹// \\brief x›\n};\n'],
    ['struct S<(1)> { S(a * b); // \\brief x\n};\n', 'struct S<(1)> { S(a * b); ‹// \\brief x›\n};\n'],
    ['struct [[x]] S { S(a * b); // \\brief x\n};\n', 'struct [[x]] S { S(a * b); ‹// \\brief x›\n};\n'],
    ['}\nint v; // \\brief x\n', '}\nint v; ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    [' typedef struct {\n  int a;\n} T; // \\brief x\n', ' typedef struct {\n  int a;\n} T; ‹// \\brief x›\n'],
    ['typedef struct {} a {}\nint v; // \\brief x\n', 'typedef struct {} a {}\nint v; ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['struct S final { // \\brief x\n  int v;\n};\n', 'struct S final { ⟪// ⟫‹\\brief x›\n  int v;\n};\n'],
    ['T f(); // \\brief x\n', 'T f(); ‹// \\brief x›\n'],
    ['T f(a * b) noexcept; // \\brief x\n', 'T f(a * b) noexcept; ‹// \\brief x›\n'],
    ['T f(a * b) throw(); // \\brief x\n', 'T f(a * b) throw(); ‹// \\brief x›\n'],
    ['int AR; int f(int x); // \\brief x\n', 'int AR; int f(int x); ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['int f(int x\n#define\u0080\n); // \\brief x\n', 'int f(int x\n#define\u0080\n); ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['/** \\brief y */\nusing A::f /**< \\brief x */;\n', '⟪/**⟫‹ ›⟪\\brief⟫‹ ›⟪y⟫‹ */›\nusing A::f ‹/**< \\brief x */›;\n'],
    ['typedef struct {} a {\n a(b * c); // \\brief x\n};\n', 'typedef struct {} a {\n a(b * c); ⟪// \\brief⟫‹ ›⟪x⟫\n};\n'],
    ['using f {\n T t(a * b); // \\brief x\n}\n', 'using f {\n T t(a * b); ⟪// \\brief⟫‹ ›⟪x⟫\n}\n'],
    ['T f(... *); // \\brief x\n', 'T f(... *); ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['T f(a, ... *); // \\brief x\n', 'T f(a, ... *); ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['T f(:: *); // \\brief x\n', 'T f(:: *); ‹// \\brief x›\n'],
    ['T f(A<b) ) /** \\brief x */ x;\n', 'T f(A<b) ) ⟪/**⟫‹ ›⟪\\brief⟫‹ ›⟪x⟫‹ */› x;\n'],
    ['int v = 1signals:\nint f(int x); // \\brief x\n', 'int v = 1signals:\nint f(int x); ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['int v = 1.signals:\nint f(int x); // \\brief x\n', 'int v = 1.signals:\nint f(int x); ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['int v = 1e+signals:\nint f(int x); // \\brief x\n', 'int v = 1e+signals:\nint f(int x); ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['int v = 1e-signals:\nint f(int x); // \\brief x\n', 'int v = 1e-signals:\nint f(int x); ⟪// \\brief⟫‹ ›⟪x⟫\n'],
    ['int v = \'a /* c */;\nint f(int x); // \\brief x\n', 'int v = \'a ‹/* c */›;\nint f(int x); ‹// \\brief x›\n'],
    ['::/*\\b*/~();', '::‹/*\\b*/›~();'],
    ['A/*\\b*/~();', 'A⟪/*\\⟫‹b*/›~();'],
    ['template<c>v f(){T t(*);//\\b', 'template<c>v f(){T t(*);⟪//\\b⟫'],
    ['/* a; */\nint x; ///< \\brief x\n', '‹/* a; */›\nint x; ⟪///<⟫‹ ›⟪\\brief⟫‹ ›⟪x⟫\n'],
  ];
  for (const [t, m] of cases) assert.equal(marked('a.cc', t), m, JSON.stringify(t));
});

test('comments: a C or C++ statement that may declare a function or a variable, and a macro\'s statement: by the names the text declares (§127)', () => {
  // [before, after, whether clang -Wdocumentation's diagnostics differ in a reading, whether it is C too]; each checked
  // with clang 18 as C++, the ones marked as C too
  const rows: [string, string, boolean, boolean?][] = [
    // the statement's own type: a parameter's first word its specifiers have too (were it no type, the statement would
    // declare nothing); a qualified one or another word: a variable
    ['struct T { T(int); };\nT *f(T *p); // \\brief x\n', 'struct T { T(int); };\nT *f(T *p); // \\bried x\n', false],
    ['struct T { T(int); };\nT f(T); // \\brief x\n', 'struct T { T(int); };\nT f(T); // \\bried x\n', false],
    ['struct T { T(int); };\nT &f(T &r); // \\brief x\n', 'struct T { T(int); };\nT &f(T &r); // \\bried x\n', false],
    ['struct T { T(int); };\nstatic T *f(T *p); // \\brief x\n', 'struct T { T(int); };\nstatic T *f(T *p); // \\bried x\n', false],
    ['struct T { T(int); };\nvoid h() {\n  T *f(T *p); // \\brief x\n}\n', 'struct T { T(int); };\nvoid h() {\n  T *f(T *p); // \\bried x\n}\n', false],
    ['struct T { T(int); };\nnamespace ns { typedef long T; }\nint T2 = 1, p2 = 2;\nns::T f(T2 *p2); // \\brief x\n', 'struct T { T(int); };\nnamespace ns { typedef long T; }\nint T2 = 1, p2 = 2;\nns::T f(T2 *p2); // \\bried x\n', true],
    ['typedef long L;\nint a = 1, b = 2;\nL f(a * b); // \\brief x\n', 'typedef long L;\nint a = 1, b = 2;\nL f(a * b); // \\bried x\n', true],
    // a parameter that is a pointer to a function returning a pointer (T *(*f)(...)): its type's first word says it
    ['void *f(void *(*func)(void *), void *data1); // \\brief x\n', 'void *f(void *(*func)(void *), void *data1); // \\bried x\n', false, true],
    ['typedef int A;\nint *b;\nint t(A * (*b)); // \\brief x\n', 'typedef int A;\nint *b;\nint t(A * (*b)); // \\bried x\n', false, true],
    ['struct T { T(int); };\nint a = 1, *b = &a;\nT t(a * (*b)); // \\brief x\n', 'struct T { T(int); };\nint a = 1, *b = &a;\nT t(a * (*b)); // \\bried x\n', true],
    // a type the text declares: a typedef's (of a pointer to a function too, not its parameter's name), a tag's (C++), an
    // alias's, a type a function's parameters have (a macro's typedef: not read)
    ['typedef int I;\nint t(I); // \\brief x\n', 'typedef int I;\nint t(I); // \\bried x\n', false, true],
    ['typedef struct G G;\nint g(G *o); // \\brief x\n', 'typedef struct G G;\nint g(G *o); // \\bried x\n', false, true],
    ['struct S1 { int m; };\nint g(S1 *o); // \\brief x\n', 'struct S1 { int m; };\nint g(S1 *o); // \\bried x\n', false],
    ['class C1;\nint g(C1 *o); // \\brief x\n', 'class C1;\nint g(C1 *o); // \\bried x\n', false],
    ['enum E1 { E1a };\nint g(E1); // \\brief x\n', 'enum E1 { E1a };\nint g(E1); // \\bried x\n', false],
    ['using U1 = int;\nint g(U1); // \\brief x\n', 'using U1 = int;\nint g(U1); // \\bried x\n', false],
    ['typedef int (*cb_t)(void *ctx);\nint g(cb_t); // \\brief x\n', 'typedef int (*cb_t)(void *ctx);\nint g(cb_t); // \\bried x\n', false, true],
    ['typedef int (*cb_t)(void *ctx);\nint ctx = 1;\nint g(ctx); // \\brief x\n', 'typedef int (*cb_t)(void *ctx);\nint ctx = 1;\nint g(ctx); // \\bried x\n', true],
    ['typedef struct { int m; } U2;\nint g(U2 *o); // \\brief x\n', 'typedef struct { int m; } U2;\nint g(U2 *o); // \\bried x\n', false, true],
    ['typedef int I, *PI;\nint g(PI); // \\brief x\n', 'typedef int I, *PI;\nint g(PI); // \\bried x\n', false, true],
    ['#define DECL_T(n) typedef int n;\nDECL_T(V)\nvoid h1(V v, int n);\nint t(V); // \\brief x\n', '#define DECL_T(n) typedef int n;\nDECL_T(V)\nvoid h1(V v, int n);\nint t(V); // \\bried x\n', false, true],
    ['#define DECL_T(n) typedef int n;\nDECL_T(V)\nV *h1(const char *s);\nint t(V *p); // \\brief x\n', '#define DECL_T(n) typedef int n;\nDECL_T(V)\nV *h1(const char *s);\nint t(V *p); // \\bried x\n', false, true],
    // a name the text declares as a type and as anything else: a parameter's, a local variable's, an enumerator's, a
    // function's, a variable's of another scope or a class's name hidden
    ['typedef int I2;\nvoid h(int I2) {\n  int t(I2); // \\brief x\n}\n', 'typedef int I2;\nvoid h(int I2) {\n  int t(I2); // \\bried x\n}\n', true],
    ['typedef int I3;\nvoid h() {\n  int I3 = 1;\n  int t(I3); // \\brief x\n}\n', 'typedef int I3;\nvoid h() {\n  int I3 = 1;\n  int t(I3); // \\bried x\n}\n', true],
    ['namespace n4 { typedef int I4; }\nenum { I4 = 1 };\nint t(I4); // \\brief x\n', 'namespace n4 { typedef int I4; }\nenum { I4 = 1 };\nint t(I4); // \\bried x\n', true],
    ['namespace n5 { typedef int I5; }\nint I5(int);\nbool t(I5); // \\brief x\n', 'namespace n5 { typedef int I5; }\nint I5(int);\nbool t(I5); // \\bried x\n', true],
    ['struct S6 { typedef int I6; };\nint I6 = 2;\nint t(I6); // \\brief x\n', 'struct S6 { typedef int I6; };\nint I6 = 2;\nint t(I6); // \\bried x\n', true],
    ['struct st { int m; };\nint st = 1;\nint t(st); // \\brief x\n', 'struct st { int m; };\nint st = 1;\nint t(st); // \\bried x\n', true],
    ['typedef int I7;\nnamespace n7 { int I7 = 1;\nint t(I7); // \\brief x\n}\n', 'typedef int I7;\nnamespace n7 { int I7 = 1;\nint t(I7); // \\bried x\n}\n', true],
    // a macro's statement, M(...);: a function-like macro defined before it, what its ( ) holds no declarator (a
    // number, a ,); T(x); declares x, so does a macro taken back with #undef or defined after it
    ['#define M1(x)\nstruct X {\n  M1(x); // \\brief x\n};\n', '#define M1(x)\nstruct X {\n  M1(x); // \\bried x\n};\n', false, true],
    ['#define M2(x) int x\nM2(v); // \\brief x\n', '#define M2(x) int x\nM2(v); // \\bried x\n', false, true],
    ['#define M3(a, b) int a = b\nM3(v, 1); // \\brief x\n', '#define M3(a, b) int a = b\nM3(v, 1); // \\bried x\n', false, true],
    ['struct T { T(int); };\nvoid h() {\n  T(1); // \\brief x\n}\n', 'struct T { T(int); };\nvoid h() {\n  T(1); // \\bried x\n}\n', false],
    ['void t0(int, int);\nvoid h() {\n  t0(1, 2); // \\brief x\n}\n', 'void t0(int, int);\nvoid h() {\n  t0(1, 2); // \\bried x\n}\n', false, true],
    ['struct T { T(); };\nvoid h() {\n  T(x); // \\brief x\n}\n', 'struct T { T(); };\nvoid h() {\n  T(x); // \\bried x\n}\n', true],
    ['struct T { T(); };\nstruct X {\n  T(m); // \\brief x\n};\n', 'struct T { T(); };\nstruct X {\n  T(m); // \\bried x\n};\n', true],
    ['#define M4(x) int x\n#undef M4\ntypedef int M4;\nM4(v); // \\brief x\n', '#define M4(x) int x\n#undef M4\ntypedef int M4;\nM4(v); // \\bried x\n', true, true],
    ['typedef int M5;\nM5(v); // \\brief x\n#define M5(x)\n', 'typedef int M5;\nM5(v); // \\bried x\n#define M5(x)\n', true, true],
    // a macro's ( group as the type, its name the word whose ( group ends the statement or has a function's tail after it
    ['#define EXP(t) extern t\nEXP(int) f(int x); // \\brief x\n', '#define EXP(t) extern t\nEXP(int) f(int x); // \\bried x\n', false, true],
    ['#define EXP(t) extern t\nEXP(int) v; // \\brief x\n', '#define EXP(t) extern t\nEXP(int) v; // \\bried x\n', true, true],
    ['#define EXP(t) extern t\nEXP(int) v(1); // \\brief x\n', '#define EXP(t) extern t\nEXP(int) v(1); // \\bried x\n', true],
    ['struct T { T(int); };\n#define EXP(t) t\nEXP(T) f(T *p); // \\brief x\n', 'struct T { T(int); };\n#define EXP(t) t\nEXP(T) f(T *p); // \\bried x\n', false],
    ['#define EXP(t) t\nint a = 1;\nEXP(int) g(a); // \\brief x\n', '#define EXP(t) t\nint a = 1;\nEXP(int) g(a); // \\bried x\n', true],
    ['#define EXP2(t) t\ntypedef struct { int m; } st2;\nextern EXP2(int) f(st2 *s) __attribute__((nothrow)); // \\brief x\n', '#define EXP2(t) t\ntypedef struct { int m; } st2;\nextern EXP2(int) f(st2 *s) __attribute__((nothrow)); // \\bried x\n', false, true],
    ['#define EXP(t) t\nint I8 = 1;\nEXP(int) f(I8); // \\brief x\n', '#define EXP(t) t\nint I8 = 1;\nEXP(int) f(I8); // \\bried x\n', true],
    ['#define EXPV(t) t\nEXPV(int) *f(int *p); // \\brief x\n', '#define EXPV(t) t\nEXPV(int) *f(int *p); // \\bried x\n', false, true],
    // a comment between a macro and the name: with -fparse-all-comments the doc comment before it is no longer the
    // declaration's (clang takes none for a declaration whose name a macro gives, before it or after)
    ['#define EXP(t) extern t\n/** \\param q x */\nEXP(int)\nf(int a);\n', '#define EXP(t) extern t\n/** \\param q x */\nEXP(int) // note\nf(int a);\n', true, true],
    ['#define ATTR(x) __attribute__((x))\n/** \\param q x */\nATTR(const)\nint f(int a);\n', '#define ATTR(x) __attribute__((x))\n/** \\param q x */\nATTR(const) // note\nint f(int a);\n', true, true],
    ['#define DV(x) int x;\n/// \\param q b\nDV(x)\nint f(int y);\n', '#define DV(x) int x;\n/// \\param q b\nDV(x) ///< note\nint f(int y);\n', true, true],
    // the statement's own type: one :: qualifies is no word its parameters' first may be (ns::T f(T *p)); a parameter's
    // first word with :: after it, a part with no word first (*p: an expression's; ::b, after a function's int b)
    ['namespace ns { typedef long T; }\nint T = 1, p = 2;\nns::T f(T *p); // \\brief x\n', 'namespace ns { typedef long T; }\nint T = 1, p = 2;\nns::T f(T *p); // \\bried x\n', true],
    ['struct A { A(int); static int x; };\nA i(A::x); // \\brief x\n', 'struct A { A(int); static int x; };\nA i(A::x); // \\bried x\n', true],
    ['struct T { T(int); };\nint *p;\nvoid h(int);\nT t(*p); // \\brief x\n', 'struct T { T(int); };\nint *p;\nvoid h(int);\nT t(*p); // \\bried x\n', true],
    ['struct T { T(int, int); };\nint a = 1, *p = &a;\nvoid h(int, int);\nT t(a, *p); // \\brief x\n', 'struct T { T(int, int); };\nint a = 1, *p = &a;\nvoid h(int, int);\nT t(a, *p); // \\bried x\n', true],
    ['int f(int a, int b);\nstruct T { T(int, int); };\nint a = 1, b = 2;\nT t(a, ::b); // \\brief x\n', 'int f(int a, int b);\nstruct T { T(int, int); };\nint a = 1, b = 2;\nT t(a, ::b); // \\bried x\n', true],
    // a macro's statement, M(...);: a declarator in its ( ) (in a ( group, with [ ], a * const), an expression's , or +
    // after a group (a call); an #ifdef and a line before the #define leave the macro defined
    ['struct T { T(); };\nvoid h() {\n  T((x)); // \\brief x\n}\n', 'struct T { T(); };\nvoid h() {\n  T((x)); // \\bried x\n}\n', true],
    ['struct T { T(); };\nvoid h() {\n  T(*(x)); // \\brief x\n}\n', 'struct T { T(); };\nvoid h() {\n  T(*(x)); // \\bried x\n}\n', true],
    ['struct T { T(); };\nvoid h() {\n  T(x[1]); // \\brief x\n}\n', 'struct T { T(); };\nvoid h() {\n  T(x[1]); // \\bried x\n}\n', true],
    ['struct T { T(); };\nstruct X {\n  T(*const x); // \\brief x\n};\n', 'struct T { T(); };\nstruct X {\n  T(*const x); // \\bried x\n};\n', true],
    ['void t0(int, int);\nint a, b;\nvoid h() {\n  t0(a, b); // \\brief x\n}\n', 'void t0(int, int);\nint a, b;\nvoid h() {\n  t0(a, b); // \\bried x\n}\n', false, true],
    ['#define M1(x)\n#ifdef M1\n#endif\nstruct X {\n  M1(x); // \\brief x\n};\n', '#define M1(x)\n#ifdef M1\n#endif\nstruct X {\n  M1(x); // \\bried x\n};\n', false, true],
    ['int a5;\n#define M1(x)\nstruct X {\n  M1(x); // \\brief x\n};\n', 'int a5;\n#define M1(x)\nstruct X {\n  M1(x); // \\bried x\n};\n', false, true],
    ['void g(void);\nvoid f(void) {\n  g(); // \\brief x\n}\n', 'void g(void);\nvoid f(void) {\n  g(); // \\bried x\n}\n', false, true],
    ['void T(int);\nint x[2], y;\nvoid h(void) {\n  T(x[1] + y); // \\brief x\n}\n', 'void T(int);\nint x[2], y;\nvoid h(void) {\n  T(x[1] + y); // \\bried x\n}\n', false, true],
    ['void T(int);\nint x, y;\nvoid h(void) {\n  T((x) + y); // \\brief x\n}\n', 'void T(int);\nint x, y;\nvoid h(void) {\n  T((x) + y); // \\bried x\n}\n', false, true],
    // a name the text declares as anything else: a declarator list's, a parameter's after * or &, one a using names
    // (x declared where the text does not show it); as a type: a typedef's after a pointer to a function or a function
    ['typedef int I;\nvoid h() {\n  int x[2], I;\n  int t(I); // \\brief x\n}\n', 'typedef int I;\nvoid h() {\n  int x[2], I;\n  int t(I); // \\bried x\n}\n', true],
    ['typedef int I;\nvoid h() {\n  int f(int a), I;\n  int t(I); // \\brief x\n}\n', 'typedef int I;\nvoid h() {\n  int f(int a), I;\n  int t(I); // \\bried x\n}\n', true],
    ['typedef int I;\nvoid h(int *I) {\n  bool t(I); // \\brief x\n}\n', 'typedef int I;\nvoid h(int *I) {\n  bool t(I); // \\bried x\n}\n', true],
    ['typedef int I;\nvoid h(int &I) {\n  int t(I); // \\brief x\n}\n', 'typedef int I;\nvoid h(int &I) {\n  int t(I); // \\bried x\n}\n', true],
    ['#define DECL(n) int n = 1;\nnamespace N { DECL(x) }\nusing N::x;\nstruct T { T(int); };\nT t(x); // \\brief x\n', '#define DECL(n) int n = 1;\nnamespace N { DECL(x) }\nusing N::x;\nstruct T { T(int); };\nT t(x); // \\bried x\n', true],
    ['typedef int (*fp)(int), G;\nint t(G); // \\brief x\n', 'typedef int (*fp)(int), G;\nint t(G); // \\bried x\n', false, true],
    ['typedef int F(int a), G;\nint t(G); // \\brief x\n', 'typedef int F(int a), G;\nint t(G); // \\bried x\n', false, true],
    // a class's name before its base, an attribute, final, a template's arguments: a constructor's; a function's tail of
    // macros
    ['struct S {};\ntypedef int U;\nstruct X : S {\n  X(U); // \\brief x\n};\n', 'struct S {};\ntypedef int U;\nstruct X : S {\n  X(U); // \\bried x\n};\n', false],
    ['typedef int U;\nstruct __attribute__((packed)) X {\n  X(U); // \\brief x\n};\n', 'typedef int U;\nstruct __attribute__((packed)) X {\n  X(U); // \\bried x\n};\n', false],
    ['typedef int U;\nstruct X final {\n  X(U); // \\brief x\n};\n', 'typedef int U;\nstruct X final {\n  X(U); // \\bried x\n};\n', false],
    ['template <class A> struct X;\ntemplate <class A> struct X<A *> {\n  X(A); // \\brief x\n};\n', 'template <class A> struct X;\ntemplate <class A> struct X<A *> {\n  X(A); // \\bried x\n};\n', false],
    ['#define NOTHROW __attribute__((nothrow))\nint f(int x) NOTHROW; // \\brief x\n', '#define NOTHROW __attribute__((nothrow))\nint f(int x) NOTHROW; // \\bried x\n', false, true],
    ['#define ATTR(x) __attribute__((x))\n#define NOTHROW __attribute__((nothrow))\nATTR(const) int f(int x) NOTHROW; // \\brief x\n', '#define ATTR(x) __attribute__((x))\n#define NOTHROW __attribute__((nothrow))\nATTR(const) int f(int x) NOTHROW; // \\bried x\n', false, true],
    ['struct B { virtual ~B(); };\n#define OVERRIDE override\nstruct X : B {\n  ~X() OVERRIDE; // \\brief x\n};\n', 'struct B { virtual ~B(); };\n#define OVERRIDE override\nstruct X : B {\n  ~X() OVERRIDE; // \\bried x\n};\n', false],
  ];
  const lines = (f: string, t: string) => code(f, t)?.filter((l) => l.trim() !== '');
  for (const [b, a, differs, c] of rows)
    for (const f of c ? ['a.c', 'a.h', 'a.cc', 'a.hpp'] : ['a.cc', 'a.hpp'])
      (differs ? assert.notDeepEqual : assert.deepEqual)(lines(f, b), lines(f, a), `${f} ${JSON.stringify(b)} ${JSON.stringify(a)}`);
  for (const f of ['a.c', 'a.cc']) {
    // a type the text declares: none; one it does not (a macro's typedef, a header's), a declarator list, a word after a
    // macro's type that may be a variable's name (M1(x) M2(y) z;): kept
    assert.equal(marked(f, 'typedef unsigned long VALUE;\nsize_t ruby_stack_length(VALUE **topnotch); // \\brief x\n'), 'typedef unsigned long VALUE;\nsize_t ruby_stack_length(VALUE **topnotch); ‹// \\brief x›\n');
    assert.equal(marked(f, 'size_t ruby_stack_length(VALUE **topnotch); // \\brief x\n'), 'size_t ruby_stack_length(VALUE **topnotch); ⟪// \\brief⟫‹ ›⟪x⟫\n');
    assert.equal(marked(f, '#define DECL_T(n) typedef int n;\nDECL_T(V)\nint t(V *p); // \\brief x\n'), '#define DECL_T(n) typedef int n;\nDECL_T(V)\nint t(V *p); ⟪// \\brief⟫‹ ›⟪x⟫\n');
    assert.equal(marked(f, 'typedef int T;\nT f(T *p), *g(T *q); // \\brief x\n'), 'typedef int T;\nT f(T *p), *g(T *q); ⟪// \\brief⟫‹ ›⟪x⟫\n');
    assert.equal(marked(f, 'extern LZMA_API(void) lzma_end(lzma_stream *strm) lzma_nothrow; // \\brief x\n'), 'extern LZMA_API(void) lzma_end(lzma_stream *strm) lzma_nothrow; ⟪// \\brief⟫‹ ›⟪x⟫\n');
    // a macro's type (one not defined in the text too), macros before it, one that ends the statement: none
    assert.equal(marked(f, 'typedef struct lzma_stream lzma_stream;\nextern LZMA_API(void) lzma_end(lzma_stream *strm); // \\brief x\n'), 'typedef struct lzma_stream lzma_stream;\nextern LZMA_API(void) lzma_end(lzma_stream *strm); ‹// \\brief x›\n');
    assert.equal(marked(f, 'FT_EXPORT( FT_Error )\nFT_Foo( FT_Library library ); // \\brief x\n'), 'FT_EXPORT( FT_Error )\nFT_Foo( FT_Library library ); ‹// \\brief x›\n');
    assert.equal(marked(f, 'RBIMPL_ATTR_COLD() RBIMPL_ATTR_NORETURN() void rb_f(void); // \\brief x\n'), 'RBIMPL_ATTR_COLD() RBIMPL_ATTR_NORETURN() void rb_f(void); ‹// \\brief x›\n');
    // a comment between the macro and the name: with -fparse-all-comments a trailing one, which no declaration takes but
    // which takes the doc comment before it from the function: its opening
    assert.equal(marked(f, 'FT_EXPORT( FT_Error ) // \\brief x\nFT_Foo( FT_Library library );\n'), 'FT_EXPORT( FT_Error ) ⟪// ⟫‹\\brief x›\nFT_Foo( FT_Library library );\n');
    // macros before a doc comment: the doc comment is the definition's
    assert.equal(marked(f, 'RBIMPL_ATTR_PURE_UNLESS_DEBUG()\nRBIMPL_ATTR_ARTIFICIAL()\n/** \\param q x */\nstatic inline VALUE\nRREGEXP_SRC(VALUE rexp)\n{\n    return rexp;\n}\n'), 'RBIMPL_ATTR_PURE_UNLESS_DEBUG()\nRBIMPL_ATTR_ARTIFICIAL()\n⟪/**⟫‹ ›⟪\\param⟫‹ ›⟪q⟫‹ ›⟪x⟫‹ */›\nstatic inline VALUE\nRREGEXP_SRC(VALUE rexp)\n{\n    return rexp;\n}\n');
    // a typedef that a \ continues (the statement is one that may take any: its names are not read): kept
    assert.equal(marked(f, 'typedef int \\\nI;\nint t(I); // \\brief x\n'), 'typedef int \\\nI;\nint t(I); ⟪// \\brief⟫‹ ›⟪x⟫\n');
  }
  // a name a using declaration names, whatever N::x is (a type here, one the text does not show may be anything): kept
  assert.equal(marked('a.cc', 'namespace N { typedef int x; }\nusing N::x;\nint t(x); // \\brief x\n'), 'namespace N { typedef int x; }\nusing N::x;\nint t(x); ⟪// \\brief⟫‹ ›⟪x⟫\n');
});

test('comments: what a C or C++ statement declares by the names of the text, one step off: the texts that tell each step apart (§127)', () => {
  // this module's readings, not checked with clang (most are not C++): each text reads otherwise if one condition of
  // the macro's statement, the statement's own type, cDeclarator or cNames goes the other way (the mutants of §127
  // that the tests above do not tell apart)
  const cases: [string, string][] = [
    ['#\tdefine g(\ng(x);//\\p', '#\tdefine g(\ng(x);‹//\\p›'],
    ['#define  f(\nf(x);//\\b', '#define  f(\nf(x);‹//\\b›'],
    ['#define M4(\n#a M4\ntypedef;M4(v);//\\b', '#define M4(\n#a M4\ntypedef;M4(v);‹//\\b›'],
    ['#define M1(x)\n#undef M1(\nM1(x);//\\b', '#define M1(x)\n#undef M1(\nM1(x);⟪//\\b⟫'],
    ['V<>struct Z{\nZ(T);//\\b', 'V<>struct Z{\nZ(T);‹//\\b›'],
    ['struct Z [1] {\nZ(T);//\\b', 'struct Z [1] {\nZ(T);‹//\\b›'],
    ['struct S{S()f;//\\b', 'struct S{S()f;‹//\\b›'],
    ['v f()g;//\\b', 'v f()g;‹//\\b›'],
    ['void f(T);//\\b', 'void f(T);‹//\\b›'],
    ['::p f(p*p);//\\b', '::p f(p*p);⟪//\\b⟫'],
    ['g<>f(g*p);//\\b', 'g<>f(g*p);‹//\\b›'],
    ['using p;p<>f(p*p);//\\b', 'using p;p<>f(p*p);‹//\\b›'],
    ['f\ni(f<>);//\\b', 'f\ni(f<>);‹//\\b›'],
    ['v h(int);i t(g<>);//\\b', 'v h(int);i t(g<>);⟪//\\b⟫'],
    ['a\ni(a::);//\\p', 'a\ni(a::);⟪//\\p⟫'],
    ['typedef int I;\nT t(I,a+b);//\\b', 'typedef int I;\nT t(I,a+b);⟪//\\b⟫'],
    ['union V;\nT t(V,b);//\\b', 'union V;\nT t(V,b);‹//\\b›'],
    ['N(x[]);//\\b', 'N(x[]);⟪//\\b⟫'],
    ['N((x));//\\b', 'N((x));⟪//\\b⟫'],
    ['T(*(x));//\\b', 'T(*(x));⟪//\\b⟫'],
    ['T(*const x);//\\b', 'T(*const x);⟪//\\b⟫'],
    ['M(struct S);//\\b', 'M(struct S);⟪//\\b⟫'],
    ['i(static);//\\b', 'i(static);‹//\\b›'],
    ['S(const);//\\b', 'S(const);‹//\\b›'],
    ['i(volatile);//\\b', 'i(volatile);‹//\\b›'],
    ['a(x,);//\\b', 'a(x,);‹//\\b›'],
    ['i a=typedef;\nT t(a*b);//\\b', 'i a=typedef;\nT t(a*b);⟪//\\b⟫'],
    ['using N::x;\nint t(N);//\\b', 'using N::x;\nint t(N);⟪//\\b⟫'],
    ['typedef(N;i t(N);//\\b', 'typedef(N;i t(N);⟪//\\b⟫'],
    ['typedef)ctx;i g(ctx);//\\b', 'typedef)ctx;i g(ctx);‹//\\b›'],
    ['typedef int(*fp)(int(*cb)(int));\nint t(cb);//\\b', 'typedef int(*fp)(int(*cb)(int));\nint t(cb);⟪//\\b⟫'],
    ['typedef int A[*x,y];\nint t(x);//\\b', 'typedef int A[*x,y];\nint t(x);⟪//\\b⟫'],
    ['union N;\nN::X f(N*p);//\\b', 'union N;\nN::X f(N*p);‹//\\b›'],
    ['union p;extern""\ni t(p&p);//\\p', 'union p;extern«""»\ni t(p&p);⟪//\\p⟫'],
  ];
  for (const [t, m] of cases) assert.equal(marked('a.cc', t), m, JSON.stringify(t));
});
