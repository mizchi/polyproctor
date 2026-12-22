// The states of a sharded run, put back together. Every machine of a sharded run (src/shard.ts)
// starts from the same state, the base (.proctor/<config>/ as the CI restored it), learns from its
// own units and leaves its own history.json, coverage-map.json and results.db. `ppr state merge
// DIR ...` merges them into the base, so the next run's machines start from what all of them
// learned, and split the same way.
//
// A three-way merge against the base, record by record:
//   - a record that one state changed (added, or removed) is taken from it;
//   - one that several changed: a counter that only grows by observations (the co-failure sums, the
//     risk tallies) takes the base plus each state's increase; any other record is taken from the
//     state with the most observations (n, or the length of obs). A suite split over the machines
//     learned its launch cost on each of them, and the larger sample stands until a run learns again;
//   - coverage map entries are records keyed by their test; one that several recorded keeps the
//     latest (at). The snapshots are the union, pruned to those an entry or the inventory refers to.
//
// The base must be the state the machines started from: a record that a later run changed in the
// base, and that a machine left as it was, would otherwise read as changed by the machine.

import { isDeepStrictEqual } from 'node:util';
import type { CoverageMap, MapEntry } from './affected.ts';
import type { HistoryData } from './history.ts';
import type { RiskHistory } from './risk.ts';

type Table<T> = Record<string, T>;
type Pick<T> = (changed: T[], base: T | undefined) => T;

/** observations behind a record: its n, the length of its obs, or those of the records inside it */
export function observationsOf(v: unknown): number {
  if (!v || typeof v !== 'object') return 0;
  const o = v as Record<string, unknown>;
  if (typeof o.n === 'number') return o.n;
  if (Array.isArray(o.obs)) return o.obs.length;
  return Object.values(o).reduce<number>((a, x) => a + observationsOf(x), 0);
}

/** the changed record with the most observations; the last state's on a tie */
export const mostObserved = <T>(changed: T[]): T => changed.reduce((best, v) => (observationsOf(v) >= observationsOf(best) ? v : best));

/** counters: the base plus each state's increase, numeric field by field (never below 0) */
export function counterSum<T>(changed: T[], base: T | undefined): T {
  const b = (base ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = { ...b };
  for (const c of changed as Record<string, unknown>[])
    for (const [k, v] of Object.entries(c)) {
      if (typeof v !== 'number') {
        out[k] ??= v;
        continue;
      }
      const was = typeof b[k] === 'number' ? (b[k] as number) : 0;
      out[k] = Math.max(0, ((out[k] as number | undefined) ?? was) + v - was);
    }
  return out as T;
}

/**
 * Three-way merge of tables: a key that no state changed keeps the base's record; one that some
 * changed takes theirs (pick, when several did); one that every state that changed it removed goes.
 */
export function merge3<T>(base: Table<T> | undefined, states: (Table<T> | undefined)[], pick: Pick<T> = mostObserved): Table<T> {
  const b = base ?? {};
  const out: Table<T> = { ...b };
  const keys = new Set(states.flatMap((s) => Object.keys(s ?? {})).concat(Object.keys(b)));
  for (const k of keys) {
    const changed = states.filter((s) => !isDeepStrictEqual((s ?? {})[k], b[k])).map((s) => (s ?? {})[k]);
    if (!changed.length) continue;
    const kept = changed.filter((v): v is T => v !== undefined);
    if (!kept.length) delete out[k];
    else out[k] = kept.length === 1 ? kept[0] : pick(kept, b[k]);
  }
  return out;
}

/** The machines' history.json files into the base's. */
export function mergeHistory(base: HistoryData, states: HistoryData[]): HistoryData {
  const out = { ...base } as Record<string, unknown>;
  const fields = new Set([...Object.keys(base), ...states.flatMap((s) => Object.keys(s))]);
  for (const f of fields) {
    const b = (base as unknown as Record<string, unknown>)[f];
    const ss = states.map((s) => (s as unknown as Record<string, unknown>)[f]);
    if (f === 'coFail') {
      // sums of the estimate over runs: every machine adds its own
      const changed = ss.filter((s) => s !== undefined && !isDeepStrictEqual(s, b));
      if (changed.length) out[f] = counterSum(changed, b);
    } else if (f === 'failShares') {
      // shares without a count: the mean of those that changed
      out[f] = merge3(b as Table<number>, ss as Table<number>[], (vs) => vs.reduce((a, x) => a + x, 0) / vs.length);
    } else if (f === 'machine') {
      // one record (the cores lost on the machine), not a table: the changed one with the most observations
      const changed = ss.filter((s) => s !== undefined && !isDeepStrictEqual(s, b));
      if (changed.length) out[f] = mostObserved(changed);
    } else out[f] = merge3(b as Table<unknown>, ss as Table<unknown>[]);
  }
  return out as unknown as HistoryData;
}

const entryKey = (e: MapEntry) => `${e.suite}\0${e.unit}\0${e.name.join('\0')}`;
const latest = (vs: MapEntry[]) => vs.reduce((a, e) => (e.at >= a.at ? e : a));

function mergeRisk(base: RiskHistory | undefined, states: (RiskHistory | undefined)[]): RiskHistory | undefined {
  if (!base && states.every((s) => !s)) return undefined;
  const fields = ['kinds', 'tests', 'idle', 'files', 'lines'] as const;
  const out = Object.fromEntries(fields.map((f) => [f, merge3(base?.[f] as Table<{ n: number; f: number }>, states.map((s) => s?.[f] as Table<{ n: number; f: number }>), counterSum)])) as unknown as RiskHistory;
  // the tallies of their own (the changed lines', §99; the line observations', named or not, §100): as a table
  const one = (h: RiskHistory | undefined): Table<{ n: number; f: number }> => Object.fromEntries(TALLIES.flatMap((k) => (h?.[k] ? [[k, h[k]]] : [])));
  return { ...out, ...merge3(one(base), states.map(one), counterSum) };
}

/** the risk history's tallies outside its tables */
const TALLIES = ['changed', 'named', 'plain'] as const;

/** The machines' coverage-map.json files into the base's. */
export function mergeMaps(base: CoverageMap, states: CoverageMap[]): CoverageMap {
  const table = (m: CoverageMap) => Object.fromEntries(m.entries.map((e) => [entryKey(e), e]));
  const merged = merge3(table(base), states.map(table), latest);
  // the base's order, then what the machines added
  const order = [...new Set([...base.entries.map(entryKey), ...states.flatMap((s) => s.entries.map(entryKey))])];
  const entries = order.flatMap((k) => (merged[k] ? [merged[k]] : []));
  const inventory = merge3(base.inventory, states.map((s) => s.inventory), (vs) => vs[vs.length - 1]);
  const history = mergeRisk(base.history, states.map((s) => s.history));
  const all = Object.assign({}, base.snapshots, ...states.map((s) => s.snapshots)) as Record<string, string>;
  const used = new Set([...entries.flatMap((e) => [...Object.values(e.files).map((f) => f.hash), ...(e.unitHash ? [e.unitHash] : [])]), ...Object.values(inventory).flatMap((m) => Object.values(m))]);
  const snapshots = Object.fromEntries(Object.entries(all).filter(([h]) => used.has(h)));
  return { version: 1, snapshots, entries, inventory, ...(history ? { history } : {}) };
}

// ---- import: a state made elsewhere ------------------------------------------------------------
//
// `ppr state import DIR` takes a state another checkout or the CI made (DIR: its .proctor/<config>/)
// into this one, so that a checkout that has run nothing yet selects as the other would: a coverage
// map's record holds the files as its test ran on them, so it is judged against this checkout's
// files as well as against those it was made on. There is no base both started from: two-way,
// record by record.
//   - a test that one of them recorded is taken from it; that both did, the newer record (at), but a
//     record of this checkout's of a test that failed here stays: it runs again until it passes here
//   - a suite's inventory (its inputs as it last ran whole) is this one's, else the other's: one
//     run's, not files from two
//   - the history's records and the risk counters: the one of more observations (this one's on a tie)

/** a table's records from either, both: pick(the other's, this one's) */
function both<T>(mine: Table<T> | undefined, other: Table<T> | undefined, pick: (o: T, m: T) => T): Table<T> {
  const out: Table<T> = { ...other };
  for (const [k, v] of Object.entries(mine ?? {})) out[k] = k in out ? pick(out[k], v) : v;
  return out;
}
const moreObserved = <T>(o: T, m: T): T => mostObserved([o, m]);

/** another state's history.json into this one's (importHistory: two-way) */
export function importHistory(mine: HistoryData, other: HistoryData): HistoryData {
  const out = { ...other, ...mine } as Record<string, unknown>;
  const m = mine as unknown as Record<string, unknown>;
  const o = other as unknown as Record<string, unknown>;
  for (const f of new Set([...Object.keys(m), ...Object.keys(o)])) {
    if (m[f] === undefined || o[f] === undefined) continue;
    // a record (the cores lost on the machine), not a table
    out[f] = f === 'machine' ? moreObserved(o[f], m[f]) : both(m[f] as Table<unknown>, o[f] as Table<unknown>, moreObserved);
  }
  return out as unknown as HistoryData;
}

/** another state's coverage-map.json into this one's: what each took from where */
export function importMap(mine: CoverageMap, other: CoverageMap): { map: CoverageMap; taken: number; kept: number } {
  const theirs = new Map(other.entries.map((e) => [entryKey(e), e]));
  let taken = 0;
  let kept = 0;
  const entries: MapEntry[] = [];
  const seen = new Set<string>();
  for (const e of mine.entries) {
    const k = entryKey(e);
    seen.add(k);
    const o = theirs.get(k);
    if (o && e.ok && o.at > e.at) {
      entries.push(o);
      taken++;
    } else {
      entries.push(e);
      if (o) kept++;
    }
  }
  for (const [k, o] of theirs)
    if (!seen.has(k)) {
      entries.push(o);
      taken++;
    }
  const inventory = { ...other.inventory, ...mine.inventory };
  const fields = ['kinds', 'tests', 'idle', 'files', 'lines'] as const;
  // the tallies outside the tables (§99, §100): the one of more observations, as the records are
  const tallies = (h: RiskHistory) => Object.fromEntries(TALLIES.flatMap((k) => (h[k] ? [[k, h[k]]] : []))) as Table<{ n: number }>;
  const history =
    mine.history && other.history
      ? ({
          ...Object.fromEntries(fields.map((f) => [f, both(mine.history![f] as Table<{ n: number }>, other.history![f] as Table<{ n: number }>, moreObserved)])),
          ...both(tallies(mine.history), tallies(other.history), moreObserved),
        } as unknown as RiskHistory)
      : (mine.history ?? other.history);
  const all = { ...other.snapshots, ...mine.snapshots };
  const used = new Set([...entries.flatMap((e) => [...Object.values(e.files).map((f) => f.hash), ...(e.unitHash ? [e.unitHash] : [])]), ...Object.values(inventory).flatMap((m) => Object.values(m))]);
  const snapshots = Object.fromEntries(Object.entries(all).filter(([h]) => used.has(h)));
  return { map: { version: 1, snapshots, entries, inventory, ...(history ? { history } : {}) }, taken, kept };
}
