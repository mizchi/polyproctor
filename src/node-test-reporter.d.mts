// Types for the node:test TAP reporter (plain JavaScript, so that any Node with the test runner
// loads it). Only what the reporter reads of node's test events.

export interface TestEvent {
  type: string;
  data: { name?: string; nesting?: number; file?: string; line?: number; column?: number; testNumber?: number; message?: string; count?: number; skip?: string | boolean; todo?: string | boolean; details?: { duration_ms?: number; type?: string; error?: unknown } };
}

export default function tap(source: AsyncIterable<TestEvent>): AsyncGenerator<string>;
