// Before each test file Vitest runs (mutation/vitest.config.ts): its temporary directories removed as
// it ends. node:test runs a file in a process of its own, and test/tmp.ts removes them at its exit;
// Vitest runs many files in a process, which it kills at the end of the run.
import { afterAll } from 'vitest';
import { removeTempDirs } from '../test/tmp.ts';

afterAll(removeTempDirs);
