// The temporary directories of a test file: made in the OS's (tmpdir()), removed when the file's
// process exits, as it passes or fails (PPR_KEEP_TMP=1 keeps them, to look into a failure). Not those
// of a process killed (SIGKILL), nor what a process the test left running writes after.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const made: string[] = [];

function removeAll() {
  if (process.env.PPR_KEEP_TMP) return;
  for (const d of made.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      // a process the test left running still writes there
    }
  }
}

/** A new directory, `<tmpdir>/<prefix>XXXXXX`, removed when the process exits. */
export function tempDir(prefix: string): string {
  if (!made.length) process.once('exit', removeAll);
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}
