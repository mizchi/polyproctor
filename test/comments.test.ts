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
