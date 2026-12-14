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
  assert.equal(commentSpans('a.html', '<!-- x -->'), undefined);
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
