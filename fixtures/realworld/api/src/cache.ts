/**
 * A small in-memory cache whose entries expire a fixed time after they were set. Used for shipping
 * estimates, which the shipping service computes per destination, date and parcel contents.
 */
import { systemClock } from './time.ts';
import type { Clock } from './time.ts';

export interface TtlCacheOptions {
  /** How long an entry lives after `set`, in milliseconds. 0 disables caching. */
  ttlMs: number;
  /** When full, `set` evicts the entry that was set longest ago. */
  maxEntries?: number;
  clock?: Clock;
}

export class TtlCache<K, V> {
  readonly #ttlMs: number;
  readonly #maxEntries: number;
  readonly #clock: Clock;
  /** Insertion-ordered: the first entry is always the oldest. */
  readonly #entries = new Map<K, { value: V; expiresAt: number }>();

  constructor(options: TtlCacheOptions) {
    if (options.ttlMs < 0) throw new RangeError('ttlMs must be >= 0');
    this.#ttlMs = options.ttlMs;
    this.#maxEntries = options.maxEntries ?? 1000;
    this.#clock = options.clock ?? systemClock;
  }

  /** Number of entries held, including expired ones not yet looked up. */
  get size(): number {
    return this.#entries.size;
  }

  /** The value, if it was set less than `ttlMs` ago. An expired entry is dropped. */
  get(key: K): V | undefined {
    const entry = this.#entries.get(key);
    if (!entry) return undefined;
    if (this.#clock() >= entry.expiresAt) {
      this.#entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  /** Stores `value` for `ttlMs` from now, replacing (and renewing) an existing entry. */
  set(key: K, value: V): void {
    if (this.#ttlMs === 0) return;
    this.#entries.delete(key);
    if (this.#entries.size >= this.#maxEntries) {
      this.#entries.delete(this.#entries.keys().next().value as K);
    }
    this.#entries.set(key, { value, expiresAt: this.#clock() + this.#ttlMs });
  }
}
