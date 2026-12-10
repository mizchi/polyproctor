// Types for the Playwright TAP reporter (plain JavaScript, so that Playwright loads it anywhere).
// Only what the reporter reads of Playwright's TestCase and TestResult.

interface TestLike {
  title: string;
  retries: number;
  location: { file: string; line: number; column: number };
  titlePath(): string[];
  outcome(): string;
}

interface ResultLike {
  duration: number;
  retry: number;
  status?: string;
  error?: { message?: string; stack?: string };
  errors?: { message?: string; stack?: string }[];
}

export default class TapReporter {
  printsToStdio(): boolean;
  onBegin(): void;
  onTestEnd(test: TestLike, result: ResultLike): void;
  onEnd(): void;
}
