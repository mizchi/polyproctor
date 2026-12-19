/**
 * A commit status as soon as the run's verdict is known (`run --status github`, §85): pending when
 * the run starts, failure the moment a test fails for good (ExecOptions.onVerdict: before the run
 * ends, and before the CI's job does: its check turns red only once the job's last step is done),
 * and the end's verdict otherwise. GitHub's REST API (POST /repos/{owner}/{repo}/statuses/{sha}),
 * with the token the CI gives (`statuses: write`) in PPR_STATUS_TOKEN, which ppr takes out of what
 * the tests' processes see, else GITHUB_TOKEN; what fails to post is a warning, never the run's failure.
 */

export type StatusState = 'pending' | 'success' | 'failure' | 'error';

export interface StatusTarget {
  /** GITHUB_API_URL (https://api.github.com) */
  api: string;
  /** owner/name: GITHUB_REPOSITORY */
  repo: string;
  /** PPR_STATUS_SHA (a pull request's head: GITHUB_SHA is its merge commit there), else GITHUB_SHA */
  sha: string;
  /** PPR_STATUS_TOKEN, else GITHUB_TOKEN */
  token: string;
  /** PPR_STATUS_CONTEXT, else ppr */
  context: string;
  /** the CI run's page */
  targetUrl?: string;
}

/** where to post, from the CI's variables, or what is missing */
export function githubStatusTarget(env: NodeJS.ProcessEnv = process.env): StatusTarget | { missing: string[] } {
  const sha = env.PPR_STATUS_SHA || env.GITHUB_SHA;
  const token = env.PPR_STATUS_TOKEN || env.GITHUB_TOKEN;
  const need = { 'PPR_STATUS_TOKEN or GITHUB_TOKEN': token, GITHUB_REPOSITORY: env.GITHUB_REPOSITORY, 'PPR_STATUS_SHA or GITHUB_SHA': sha };
  const missing = Object.entries(need).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) return { missing };
  const server = env.GITHUB_SERVER_URL || 'https://github.com';
  return {
    api: (env.GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, ''),
    repo: env.GITHUB_REPOSITORY!,
    sha: sha!,
    token: token!,
    context: env.PPR_STATUS_CONTEXT || 'ppr',
    ...(env.GITHUB_RUN_ID ? { targetUrl: `${server}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` } : {}),
  };
}

/** GitHub keeps 140 characters of a description */
export const statusDescription = (s: string) => (s.length > 140 ? `${s.slice(0, 139)}…` : s);

/** post one status; undefined when it went, else why not (the HTTP status and GitHub's message, or the error) */
export async function postStatus(t: StatusTarget, state: StatusState, description: string, timeoutMs = 10_000): Promise<string | undefined> {
  try {
    const r = await fetch(`${t.api}/repos/${t.repo}/statuses/${t.sha}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${t.token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'user-agent': 'ppr', 'x-github-api-version': '2022-11-28' },
      body: JSON.stringify({ state, context: t.context, description: statusDescription(description), ...(t.targetUrl ? { target_url: t.targetUrl } : {}) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (r.ok) return undefined;
    const text = await r.text().catch(() => '');
    let message = text.slice(0, 200);
    try {
      message = (JSON.parse(text) as { message?: string }).message ?? message;
    } catch {}
    return `${r.status} ${message}`.trim();
  } catch (e) {
    return (e as Error).message;
  }
}

/**
 * The run's statuses in order (each after the one before: a late pending must not undo a failure),
 * each failure to post said once through warn. done() waits for those under way.
 */
export function statusPoster(t: StatusTarget, warn: (line: string) => void) {
  let chain: Promise<unknown> = Promise.resolve();
  let last: StatusState | undefined;
  const post = (state: StatusState, description: string) => {
    last = state;
    chain = chain.then(async () => {
      const why = await postStatus(t, state, description);
      if (why) warn(`status: could not post ${state} to ${t.repo}@${t.sha.slice(0, 12)}: ${why}`);
    });
  };
  return { post, last: () => last, done: () => chain };
}
