// The bookshop's history for probes/realworld-replay.ts: commits as edits of fixtures/realworld, each
// on top of those before it.

export interface Edit {
  /** relative to fixtures/realworld */
  file: string;
  /** replace the one occurrence of from with to */
  from?: string;
  to?: string;
  /** or the file's whole text (a new file) */
  write?: string;
  /** or remove it */
  remove?: boolean;
}
export interface Commit {
  id: string;
  kind: 'feature' | 'break' | 'fix' | 'refactor' | 'docs' | 'test' | 'data' | 'contract' | 'style';
  message: string;
  /** what it should break, for the reader */
  expect?: string;
  edits: Edit[];
}

export const HISTORY: Commit[] = [];
