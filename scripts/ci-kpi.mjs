// The CI's side of the KPIs (docs/kpi.md, §85): what a GitHub Actions run took before and around ppr.
//
//   node scripts/ci-kpi.mjs [--state DIR]
//        in the workflow, after ppr (if: always()): when the run was created and this job started
//        (GITHUB_TOKEN with actions: read), into the run's line of DIR/kpi.jsonl (default
//        .proctor/proctor.self), and the KPIs as a table in the job's summary (GITHUB_STEP_SUMMARY)
//   node scripts/ci-kpi.mjs --runs N [--repo OWNER/NAME] [--workflow ci.yml] [--job test] [--json]
//        the latest N runs from the API (through `gh api` where gh is, else with GITHUB_TOKEN): each run's
//        phases (queue, setup, ppr, the end of the job), and the time to red (the first failure as
//        a commit status, else the job's end) or to green, from the run's creation
//
// What it cannot reach is said on stderr; it exits 0 all the same (the KPIs are never the CI's failure).

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');
const { values: flags } = parseArgs({
  options: {
    state: { type: 'string', default: join(root, '.proctor', 'proctor.self') },
    runs: { type: 'string' },
    repo: { type: 'string' },
    workflow: { type: 'string', default: 'ci.yml' },
    job: { type: 'string', default: 'test' },
    json: { type: 'boolean', default: false },
  },
});

const hasGh = spawnSync('gh', ['--version']).status === 0;

/** a GitHub REST call: in the workflow, fetch with GITHUB_TOKEN; elsewhere `gh api` where gh is */
async function api(path) {
  const token = process.env.GITHUB_TOKEN;
  if (token && (process.env.GITHUB_ACTIONS === 'true' || !hasGh)) {
    const r = await fetch(`${(process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, '')}/${path}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'ppr-ci-kpi' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw new Error(`${path}: ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r.json();
  }
  const r = spawnSync('gh', ['api', path], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`gh api ${path}: ${(r.stderr || r.error?.message || '').trim()}`);
  return JSON.parse(r.stdout);
}

const ms = (iso) => (iso ? Date.parse(iso) : undefined);
/** when a run's attempt began: the run's creation for the first, its start for a re-run's ("Re-run failed jobs") */
const startOf = (run) => ms((run.run_attempt ?? 1) > 1 ? run.run_started_at : run.created_at);
const sec = (x) => (x === undefined || !Number.isFinite(x) ? '-' : `${(x / 1000).toFixed(1)}s`);

/** the job of a run attempt: its start, end, and steps */
async function jobOf(repo, runId, attempt, name) {
  const { jobs } = await api(`repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`);
  return jobs.find((j) => j.name === name);
}

if (flags.runs === undefined) {
  // ---- in the workflow: this run's times into its KPI line, the KPIs into the job's summary
  const { GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: attempt = '1', GITHUB_JOB: job, GITHUB_STEP_SUMMARY: summary } = process.env;
  const file = join(flags.state, 'kpi.jsonl');
  try {
    if (!repo || !runId) throw new Error('GITHUB_REPOSITORY, GITHUB_RUN_ID not set: not in a workflow');
    // a re-run's attempt: from when it started (the run was created for the first)
    const run = await api(`repos/${repo}/actions/runs/${runId}/attempts/${attempt}`);
    const j = await jobOf(repo, runId, attempt, job ?? flags.job).catch(() => undefined);
    const ci = { createdAt: startOf(run), ...(j?.started_at ? { jobStartedAt: ms(j.started_at) } : {}) };
    if (!existsSync(file)) throw new Error(`${file}: no KPI line (did ppr run?)`);
    const lines = readFileSync(file, 'utf8').split('\n').filter((l) => l.trim());
    let i = lines.length - 1;
    for (; i >= 0; i--) {
      try {
        if (JSON.parse(lines[i]).runId === runId) break;
      } catch {}
    }
    if (i < 0) throw new Error(`${file}: no line of run ${runId}`);
    const r = { ...JSON.parse(lines[i]), ci };
    lines[i] = JSON.stringify(r);
    writeFileSync(`${file}.tmp`, `${lines.join('\n')}\n`);
    renameSync(`${file}.tmp`, file);
    const runAt = r.startedAt + r.startupMs;
    const told = r.failed.length && r.verdictMs !== undefined ? runAt + r.verdictMs : r.endedAt;
    const line = `run ${Number(attempt) > 1 ? `attempt ${attempt} started` : 'created'} → ${r.failed.length ? 'first failure for good' : 'ppr ends'}: ${sec(told - ci.createdAt)} (queue ${sec(ci.jobStartedAt - ci.createdAt)}, setup ${sec(r.startedAt - ci.jobStartedAt)}, ppr start ${sec(r.startupMs)}, ${r.failed.length ? `verdict ${sec(r.verdictMs)}` : `tests ${sec(r.wallMs)}`}${r.carried ? `; ${r.carried} units passed in the attempt before, not run again` : ''})`;
    console.log(`kpi: ${line}`);
    if (summary) {
      const table = spawnSync(process.execPath, [join(root, 'bin', 'ppr.mjs'), 'kpi', '--state', flags.state, '--last', '50', '--markdown'], { encoding: 'utf8' });
      appendFileSync(summary, `### ppr KPIs\n\nthis run: ${line}\n\nthe last 50 runs this state has (docs/kpi.md):\n\n${table.stdout}\n`);
    }
  } catch (e) {
    console.error(`ci-kpi: ${e.message}`);
  }
} else {
  // ---- offline: the latest runs' phases and their time to red or green
  const repo = flags.repo ?? process.env.GITHUB_REPOSITORY ?? 'mizchi/polyproctor';
  const n = Number(flags.runs);
  if (!(Number.isInteger(n) && n >= 1)) throw new Error('--runs: a whole number of runs, 1 or more');
  const { workflow_runs: runs } = await api(`repos/${repo}/actions/workflows/${flags.workflow}/runs?per_page=${Math.min(100, n)}`);
  const rows = [];
  for (const run of runs.slice(0, n)) {
    if (run.status !== 'completed') continue;
    const j = await jobOf(repo, run.id, run.run_attempt ?? 1, flags.job).catch(() => undefined);
    if (!j) continue;
    const created = startOf(run);
    const steps = j.steps ?? [];
    const test = steps.find((s) => /ppr\.mjs run|^test$/.test(s.name));
    const sha = run.pull_requests?.[0]?.head?.sha ?? run.head_sha;
    // the earliest red: ppr's failure status (--status github), else the job's end
    let status;
    if (j.conclusion === 'failure') {
      const ss = await api(`repos/${repo}/commits/${sha}/statuses?per_page=100`).catch(() => []);
      status = ss.filter((s) => s.context === 'ppr' && s.state === 'failure' && ms(s.created_at) >= created).map((s) => ms(s.created_at)).sort((a, b) => a - b)[0];
    }
    const end = ms(j.completed_at);
    rows.push({
      run: run.id,
      attempt: run.run_attempt ?? 1,
      event: run.event,
      conclusion: j.conclusion,
      queueMs: ms(j.started_at) - created,
      setupMs: test ? ms(test.started_at) - ms(j.started_at) : undefined,
      pprMs: test ? ms(test.completed_at) - ms(test.started_at) : undefined,
      afterMs: test ? end - ms(test.completed_at) : undefined,
      ...(j.conclusion === 'failure' ? { redMs: (status ?? end) - created, redBy: status ? 'status' : 'job' } : {}),
      ...(j.conclusion === 'success' ? { greenMs: end - created } : {}),
    });
  }
  if (flags.json) console.log(JSON.stringify(rows, null, 2));
  else {
    console.log('| run | event | job | queue | setup | ppr | after | red | green |\n|---|---|---|---|---|---|---|---|---|');
    for (const r of rows) console.log(`| ${r.run}${r.attempt > 1 ? ` (attempt ${r.attempt})` : ''} | ${r.event} | ${r.conclusion} | ${sec(r.queueMs)} | ${sec(r.setupMs)} | ${sec(r.pprMs)} | ${sec(r.afterMs)} | ${r.redMs === undefined ? '-' : `${sec(r.redMs)} (${r.redBy})`} | ${sec(r.greenMs)} |`);
  }
}
