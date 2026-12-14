/**
 * Client of the pricing CLI: runs `<bin> quote`, writes the request on stdin and reads the quote
 * from stdout (contracts/README.md). The CLI owns the rules (contracts/pricing-rules.md); this
 * client only checks that what comes back is a well-formed, self-consistent quote for the request.
 *
 * Outcomes: exit 0 -> `Quote`; exit 2 -> `QuoteRejectedError` (422, the CLI's message); anything
 * else -> `PricingFailureError` (502 crashed/malformed, 503 unavailable, 504 timeout).
 */
import { spawn } from 'node:child_process';
import type { Category } from './catalog.ts';
import { CURRENCIES } from './currency.ts';
import type { Currency, Region } from './currency.ts';
import { UnprocessableError, UpstreamError } from './errors.ts';
import { compileSchema } from './schema.ts';

export interface QuoteRequestItem {
  sku: string;
  category: Category;
  /** In the request's currency. */
  unitPriceCents: number;
  qty: number;
}

export interface QuoteRequest {
  region: Region;
  currency: Currency;
  /** `YYYY-MM-DD`; coupons are valid by date. */
  date: string;
  items: QuoteRequestItem[];
  coupons: string[];
  shippingCents: number;
}

export interface QuoteLine {
  sku: string;
  qty: number;
  unitPriceCents: number;
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
}

export const REJECTION_REASONS = ['unknown', 'expired', 'not-eligible', 'not-combinable'] as const;
export type RejectionReason = (typeof REJECTION_REASONS)[number];

export interface Quote {
  currency: Currency;
  lines: QuoteLine[];
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  shippingCents: number;
  totalCents: number;
  appliedCoupons: string[];
  rejectedCoupons: { code: string; reason: RejectionReason }[];
}

/** The CLI refused the request (exit 2), e.g. an unknown region. */
export class QuoteRejectedError extends UnprocessableError {
  constructor(reason: string) {
    super('quote_rejected', reason);
  }
}

export type PricingFailureKind = 'unavailable' | 'timeout' | 'crashed' | 'malformed';

const FAILURE_STATUS: Record<PricingFailureKind, 502 | 503 | 504> = { unavailable: 503, timeout: 504, crashed: 502, malformed: 502 };

/** The CLI could not be run, did not finish in time, failed, or wrote something that is not a quote. */
export class PricingFailureError extends UpstreamError {
  readonly kind: PricingFailureKind;

  constructor(kind: PricingFailureKind, message: string) {
    super(FAILURE_STATUS[kind], `pricing_${kind}`, message);
    this.kind = kind;
  }
}

const MONEY = { type: 'integer', minimum: 0 } as const;
const validateQuote = compileSchema({
  type: 'object',
  required: ['currency', 'lines', 'subtotalCents', 'discountCents', 'taxCents', 'shippingCents', 'totalCents', 'appliedCoupons', 'rejectedCoupons'],
  properties: {
    currency: { type: 'string', enum: CURRENCIES },
    lines: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['sku', 'qty', 'unitPriceCents', 'subtotalCents', 'discountCents', 'taxCents', 'totalCents'],
        properties: {
          sku: { type: 'string' },
          qty: { type: 'integer', minimum: 1 },
          unitPriceCents: MONEY,
          subtotalCents: MONEY,
          discountCents: MONEY,
          taxCents: MONEY,
          totalCents: MONEY,
        },
      },
    },
    subtotalCents: MONEY,
    discountCents: MONEY,
    taxCents: MONEY,
    shippingCents: MONEY,
    totalCents: MONEY,
    appliedCoupons: { type: 'array', items: { type: 'string' } },
    rejectedCoupons: {
      type: 'array',
      items: {
        type: 'object',
        required: ['code', 'reason'],
        properties: { code: { type: 'string' }, reason: { type: 'string', enum: REJECTION_REASONS } },
      },
    },
  },
});
const validateRejection = compileSchema({ type: 'object', required: ['error'], properties: { error: { type: 'string' } } });

/** Exit code of a request the CLI cannot price. */
const EXIT_REJECTED = 2;
/** More than this on stdout is not a quote. */
const MAX_OUTPUT_BYTES = 1024 * 1024;
const STDERR_TAIL_BYTES = 2048;

export interface PricingClientOptions {
  /** The CLI; it is run as `<bin> quote`. */
  bin: string;
  timeoutMs: number;
  /** Environment of the CLI (default: this process's). */
  env?: Readonly<Record<string, string | undefined>>;
}

interface RunResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

export class PricingClient {
  readonly #bin: string;
  readonly #timeoutMs: number;
  readonly #env: Readonly<Record<string, string | undefined>>;

  constructor(options: PricingClientOptions) {
    this.#bin = options.bin;
    this.#timeoutMs = options.timeoutMs;
    this.#env = options.env ?? process.env;
  }

  async quote(request: QuoteRequest): Promise<Quote> {
    const result = await this.#run(`${JSON.stringify(request)}\n`);
    if (result.code === EXIT_REJECTED) {
      const body = parseJson(result.stdout);
      if (validateRejection(body).length > 0) throw new PricingFailureError('malformed', `exit 2 without {"error"}: ${excerpt(result.stdout)}`);
      throw new QuoteRejectedError((body as { error: string }).error);
    }
    if (result.code !== 0) {
      const how = result.signal ? `killed by ${result.signal}` : `exit ${result.code}`;
      throw new PricingFailureError('crashed', `pricing ${how}: ${excerpt(result.stderr) || 'no output'}`);
    }
    return checkQuote(request, parseJson(result.stdout));
  }

  #run(input: string): Promise<RunResult> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const settle = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };
      const child = spawn(this.#bin, ['quote'], { env: this.#env, stdio: ['pipe', 'pipe', 'pipe'] });
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        settle(() => reject(new PricingFailureError('timeout', `pricing did not answer within ${this.#timeoutMs} ms`)));
      }, this.#timeoutMs);

      const stdout: Buffer[] = [];
      let stdoutBytes = 0;
      let stderr = Buffer.alloc(0);
      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > MAX_OUTPUT_BYTES) {
          child.kill('SIGKILL');
          settle(() => reject(new PricingFailureError('malformed', `pricing wrote more than ${MAX_OUTPUT_BYTES} bytes`)));
        } else {
          stdout.push(chunk);
        }
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = Buffer.concat([stderr, chunk]).subarray(-STDERR_TAIL_BYTES);
      });
      child.on('error', (err) => settle(() => reject(new PricingFailureError('unavailable', `cannot run ${this.#bin}: ${err.message}`))));
      child.on('close', (code, signal) =>
        settle(() => resolve({ code, signal, stdout: Buffer.concat(stdout).toString('utf8'), stderr: stderr.toString('utf8') })),
      );
      // A CLI that exits without reading stdin closes the pipe; its exit status tells what happened.
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    });
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new PricingFailureError('malformed', `pricing output is not JSON: ${excerpt(text)}`);
  }
}

function excerpt(text: string): string {
  const t = text.trim();
  return t.length > 200 ? `${t.slice(0, 200)}...` : t;
}

/**
 * Validates the CLI's output against the request and returns it as a `Quote` with only the known
 * fields: the shape, the currency, one line per requested item with its qty and unit price, the
 * shipping as given, and sums that add up.
 */
function checkQuote(request: QuoteRequest, output: unknown): Quote {
  const issues = validateQuote(output);
  if (issues.length > 0) throw new PricingFailureError('malformed', `not a quote: ${issues.slice(0, 3).map((i) => `${i.path} ${i.message}`).join('; ')}`);
  const q = output as Quote;
  const problems: string[] = [];
  if (q.currency !== request.currency) problems.push(`currency ${q.currency}, requested ${request.currency}`);
  if (q.shippingCents !== request.shippingCents) problems.push(`shipping ${q.shippingCents}, requested ${request.shippingCents}`);
  const requested = new Map(request.items.map((i) => [i.sku, i]));
  const seen = new Set<string>();
  for (const line of q.lines) {
    const item = requested.get(line.sku);
    if (!item || seen.has(line.sku)) problems.push(`unexpected line ${line.sku}`);
    else if (item.qty !== line.qty || item.unitPriceCents !== line.unitPriceCents) problems.push(`line ${line.sku} does not match the request`);
    seen.add(line.sku);
    if (line.subtotalCents - line.discountCents + line.taxCents !== line.totalCents) problems.push(`line ${line.sku} does not add up`);
  }
  if (seen.size !== requested.size) problems.push('a requested item has no line');
  const sum = (field: 'subtotalCents' | 'discountCents' | 'taxCents') => q.lines.reduce((s, l) => s + l[field], 0);
  for (const field of ['subtotalCents', 'discountCents', 'taxCents'] as const) {
    if (q[field] !== sum(field)) problems.push(`${field} is not the sum of the lines`);
  }
  if (q.subtotalCents - q.discountCents + q.taxCents + q.shippingCents !== q.totalCents) problems.push('totalCents does not add up');
  if (problems.length > 0) throw new PricingFailureError('malformed', `inconsistent quote: ${problems.join('; ')}`);

  return {
    currency: q.currency,
    lines: q.lines.map((l) => ({
      sku: l.sku,
      qty: l.qty,
      unitPriceCents: l.unitPriceCents,
      subtotalCents: l.subtotalCents,
      discountCents: l.discountCents,
      taxCents: l.taxCents,
      totalCents: l.totalCents,
    })),
    subtotalCents: q.subtotalCents,
    discountCents: q.discountCents,
    taxCents: q.taxCents,
    shippingCents: q.shippingCents,
    totalCents: q.totalCents,
    appliedCoupons: [...q.appliedCoupons],
    rejectedCoupons: q.rejectedCoupons.map((r) => ({ code: r.code, reason: r.reason })),
  };
}
