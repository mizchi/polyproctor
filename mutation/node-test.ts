// node:test as Vitest runs it, for mutation tests only: mutator runs Vitest, Jest or Bun, not node:test,
// so mutation/vitest.config.ts maps node:test here. ppr's tests use test(name, fn) and
// test(name, { skip }, fn) (a skip is a reason or false); node:test has no time limit, nor has this.
import { describe as vDescribe, test as vTest } from 'vitest';

type Fn = () => void | Promise<void>;
interface Options {
  skip?: boolean | string;
  todo?: boolean | string;
  timeout?: number;
  concurrency?: number | boolean;
}

const args = (a: Options | Fn | undefined, b: Fn | undefined): [Options, Fn] => (typeof a === 'function' ? [{}, a] : [a ?? {}, b ?? (() => {})]);

export function test(name: string, a?: Options | Fn, b?: Fn): void {
  const [o, fn] = args(a, b);
  if (o.skip || o.todo) vTest.skip(name, fn);
  else vTest(name, fn, o.timeout);
}
export const it = test;

export function describe(name: string, a?: Options | Fn, b?: Fn): void {
  const [o, fn] = args(a, b);
  if (o.skip || o.todo) vDescribe.skip(name, fn);
  else vDescribe(name, fn);
}
