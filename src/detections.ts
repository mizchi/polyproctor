// Evidence identifies a scheduled unit. Never infer a detector from the source
// of a mutation, a package exit code alone, or a coverage hit.
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, normalize, relative, resolve, sep } from 'node:path';
import { cargoTargets, goUnitOf } from './adapters.ts';
import type { SuiteSpec } from './model.ts';
import { parseAll } from './results.ts';

export type DetectionReport =
  | { schemaVersion: 1; kind: 'units'; detections: { unit: string; kills: number }[] }
  | { schemaVersion: 1; kind: 'go-test'; baseline: string; mutants: string[] };

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim();

/** A report can name its sibling logs, including those in subdirectories. */
function logReader(file: string) {
  const dir = realpathSync(dirname(file));
  return (name: unknown) => {
    if (!text(name) || isAbsolute(name)) throw new Error('expected a relative log path');
    const path = realpathSync(resolve(dir, name));
    const rel = relative(dir, path);
    if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) throw new Error('log outside report directory');
    if (!statSync(path).isFile()) throw new Error('expected a log file');
    return readFileSync(path, 'utf8');
  };
}

function goResults(log: string, baseline: boolean) {
  const packages = new Set<string>();
  const tests = new Map<string, string>();
  for (const line of log.split('\n')) {
    if (!line.trim()) continue;
    const e: unknown = JSON.parse(line);
    if (!object(e) || !text(e.Action)) throw new Error('invalid go test JSON event');
    if (baseline && (e.Action === 'fail' || e.Action === 'build-fail')) throw new Error('Go baseline failed');
    if (e.Action !== (baseline ? 'pass' : 'fail') || !text(e.Package) || e.FailedBuild) continue;
    if (text(e.Test)) tests.set(JSON.stringify([e.Package, e.Test]), e.Package);
    else packages.add(e.Package);
  }
  if (baseline && !packages.size) throw new Error('no passing package in Go baseline');
  return new Map([...tests].filter(([, pkg]) => packages.has(pkg)));
}

/** The native cargo-mutants outcomes file, alongside its log/ directory. */
async function cargoDetections(outcomes: unknown[], cwd: string, read: ReturnType<typeof logReader>) {
  const rows = outcomes.filter(object);
  const baseline = rows.filter((r) => r.scenario === 'Baseline');
  if (baseline.length !== 1 || baseline[0].summary !== 'Success') throw new Error('need a successful cargo-mutants baseline');
  const targets = await cargoTargets(cwd);
  const units = new Set<string>();
  for (const row of rows) {
    if (row.summary !== 'CaughtMutant' || !object(row.scenario) || !object(row.scenario.Mutant)) continue;
    const log = read(row.log_path);
    if (!parseAll('libtest', log, 'cargo').some((c) => c.status === 'failed')) continue;
    // Cargo's rerun instruction identifies the test target even in --verbose logs,
    // where the Running line only gives a temporary executable's path.
    const rerun = /^error: test failed, to rerun pass `(?:-p ([^\s`]+) )?--(lib|test|bin|example|bench)(?: ([^\s`]+))?`\s*$/gm;
    for (const [, pkg, kind, name] of log.matchAll(rerun)) {
      const matches = targets.filter((t) => (!pkg || t.pkg === pkg) && t.kind === kind && (kind === 'lib' || t.name === name));
      if (matches.length === 1) units.add(normalize(matches[0].unit));
    }
  }
  return units;
}

export async function readDetections(file: string, suite: SuiteSpec, cwd: string): Promise<Set<string>> {
  const report: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!object(report)) throw new Error('expected a detection report');
  const read = logReader(file);
  if (suite.adapter === 'cargo' && !('schemaVersion' in report) && Array.isArray(report.outcomes))
    return cargoDetections(report.outcomes, cwd, read);
  if (report.schemaVersion !== 1) throw new Error('expected schemaVersion 1');
  const units = new Set<string>();
  if (report.kind === 'units' && Array.isArray(report.detections)) {
    for (const row of report.detections) {
      if (!object(row) || !text(row.unit) || typeof row.kills !== 'number' || !Number.isSafeInteger(row.kills) || row.kills < 1)
        throw new Error('expected a unit and a positive kill count');
      units.add(normalize(row.unit));
    }
    return units;
  }
  if (report.kind === 'go-test' && suite.adapter === 'go' && Array.isArray(report.mutants)) {
    const unit = goUnitOf(cwd);
    const passed = goResults(read(report.baseline), true);
    for (const file of report.mutants) {
      for (const [test, pkg] of goResults(read(file), false)) {
        const path = unit(pkg);
        if (passed.has(test) && path.startsWith('./')) units.add(normalize(path));
      }
    }
    return units;
  }
  throw new Error(`invalid detection report for ${suite.adapter}`);
}
